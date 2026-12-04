import { gunzipSync } from "node:zlib";
import { raceWithAbortSignal } from "../utils/abort.ts";

const HEADER_BYTES = 5;
const MAX_FRAME_BYTES = 16 * 1024 * 1024;
const MAX_STREAM_BYTES = 64 * 1024 * 1024;

function varint(value: number): Buffer {
	const bytes: number[] = [];
	while (value >= 128) {
		bytes.push((value % 128) | 128);
		value = Math.floor(value / 128);
	}
	bytes.push(value);
	return Buffer.from(bytes);
}

export function uintField(tag: number, value: number): Buffer {
	return Buffer.concat([varint(tag * 8), varint(value)]);
}

export function bytesField(tag: number, value: string | Buffer): Buffer {
	const bytes = typeof value === "string" ? Buffer.from(value) : value;
	return Buffer.concat([varint(tag * 8 + 2), varint(bytes.length), bytes]);
}

export function messageField(tag: number, fields: readonly Buffer[]): Buffer {
	return bytesField(tag, Buffer.concat(fields));
}

export function doubleField(tag: number, value: number): Buffer {
	const bytes = Buffer.alloc(8);
	bytes.writeDoubleLE(value);
	return Buffer.concat([varint(tag * 8 + 1), bytes]);
}

export function encodeConnectRequest(payload: Buffer): Buffer<ArrayBuffer> {
	if (payload.length > MAX_FRAME_BYTES) throw new Error("Devin Connect request is too large");
	// The request is a single uncompressed Connect envelope.
	const header = Buffer.alloc(HEADER_BYTES);
	header.writeUInt32BE(payload.length, 1);
	return Buffer.concat([header, payload]);
}

/** Validate the single envelope a hook may substitute for the generated request. */
export function assertConnectRequestFrame(frame: Buffer): void {
	if (frame.length < HEADER_BYTES) throw new Error("Invalid Devin Connect request frame");
	if (frame[0] !== 0) throw new Error("Invalid Devin Connect request frame");
	const length = frame.readUInt32BE(1);
	if (length > MAX_FRAME_BYTES) throw new Error("Devin Connect request is too large");
	if (length !== frame.length - HEADER_BYTES) throw new Error("Invalid Devin Connect request frame");
}

/** Fixed-width scalars have no varint representation; they carry their wire type so callers can decode them. */
export type Fixed32Value = { fixed32: number };
export type Fixed64Value = { fixed64: bigint };
export type ProtoValue = bigint | Buffer | Fixed32Value | Fixed64Value;

export function decodeProto(bytes: Buffer): Map<number, ProtoValue[]> {
	const fields = new Map<number, ProtoValue[]>();
	let offset = 0;
	const readVarint = (): bigint => {
		let value = 0n;
		for (let shift = 0n; shift <= 63n; shift += 7n) {
			const byte = bytes[offset++];
			if (byte === undefined || (shift === 63n && byte > 1)) break;
			value |= BigInt(byte & 127) << shift;
			if (byte < 128) return value;
		}
		throw new Error("Invalid Devin Connect protobuf varint");
	};
	for (let count = 0; offset < bytes.length; count++) {
		if (count >= 65_536) throw new Error("Too many Devin Connect protobuf fields");
		const key = readVarint();
		const tag = Number(key >> 3n);
		if (tag < 1 || tag >= 2 ** 29) throw new Error("Invalid Devin Connect protobuf field");
		const wire = Number(key & 7n);
		let value: ProtoValue | undefined;
		if (wire === 0) value = readVarint();
		else if (wire === 2) {
			const length = Number(readVarint());
			if (length > bytes.length - offset) throw new Error("Truncated Devin Connect protobuf field");
			value = bytes.subarray(offset, offset + length);
			offset += length;
		} else if (wire === 5) {
			if (offset + 4 > bytes.length) throw new Error("Truncated Devin Connect protobuf field");
			value = { fixed32: bytes.readFloatLE(offset) };
			offset += 4;
		} else if (wire === 1) {
			if (offset + 8 > bytes.length) throw new Error("Truncated Devin Connect protobuf field");
			value = { fixed64: bytes.readBigInt64LE(offset) };
			offset += 8;
		} else throw new Error("Unsupported Devin Connect protobuf field type");
		if (value !== undefined) {
			const previous = fields.get(tag);
			if (previous) previous.push(value);
			else fields.set(tag, [value]);
		}
	}
	return fields;
}

/** Connect envelopes can straddle any HTTP chunk boundary. Check lengths before allocating. */
export async function* readConnectFrames(
	body: ReadableStream<Uint8Array>,
	signal?: AbortSignal,
): AsyncGenerator<{
	payload: Buffer;
	end: boolean;
}> {
	const reader = body.getReader();
	const header = Buffer.alloc(HEADER_BYTES);
	let headerOffset = 0;
	let frame: Buffer | undefined;
	let frameOffset = 0;
	let total = 0;
	try {
		for (;;) {
			const { value, done } = signal ? await raceWithAbortSignal(reader.read(), signal) : await reader.read();
			if (done) break;
			let offset = 0;
			while (offset < value.length) {
				if (!frame) {
					const count = Math.min(HEADER_BYTES - headerOffset, value.length - offset);
					header.set(value.subarray(offset, offset + count), headerOffset);
					offset += count;
					headerOffset += count;
					if (headerOffset < HEADER_BYTES) break;
					const length = header.readUInt32BE(1);
					if (length > MAX_FRAME_BYTES || header[0] > 3) throw new Error("Invalid Devin Connect frame header");
					frame = Buffer.alloc(length);
					frameOffset = 0;
				}
				const count = Math.min(frame.length - frameOffset, value.length - offset);
				frame.set(value.subarray(offset, offset + count), frameOffset);
				offset += count;
				frameOffset += count;
				if (frameOffset < frame.length) break;
				const payload = header[0] & 1 ? gunzipSync(frame, { maxOutputLength: MAX_FRAME_BYTES }) : frame;
				const end = (header[0] & 2) !== 0;
				total += payload.length + HEADER_BYTES;
				if (total > MAX_STREAM_BYTES) throw new Error("Devin Connect stream exceeded the size limit");
				yield { payload, end };
				if (end) return;
				frame = undefined;
				headerOffset = 0;
			}
		}
		throw new Error("Devin Connect stream was interrupted before its end frame");
	} finally {
		// Start the cancel, but don't let a body that never settles hold the end frame hostage.
		void reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
}
