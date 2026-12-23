/**
 * ByteReader —— PMX / PMD / VMD 共用的二进制读取器。
 *
 * 所有 read* 方法都前进游标；xxxAt 变体不前进。
 */

export class ByteReader {

	constructor( source ) {

		if ( source instanceof ArrayBuffer ) {

			this.bytes = new Uint8Array( source );
			this.view = new DataView( source );

		} else {

			this.bytes = source;
			this.view = new DataView( source.buffer, source.byteOffset, source.byteLength );

		}

		this.offset = 0;

	}

	get length() {

		return this.view.byteLength;

	}

	get remaining() {

		return this.view.byteLength - this.offset;

	}

	get eof() {

		return this.offset >= this.view.byteLength;

	}

	seek( offset ) {

		this.offset = offset;
		return this;

	}

	skip( n ) {

		this.offset += n;
		return this;

	}

	u8() {

		return this.view.getUint8( this.offset ++ );

	}

	i8() {

		return this.view.getInt8( this.offset ++ );

	}

	u16() {

		const v = this.view.getUint16( this.offset, true );
		this.offset += 2;
		return v;

	}

	i16() {

		const v = this.view.getInt16( this.offset, true );
		this.offset += 2;
		return v;

	}

	u32() {

		const v = this.view.getUint32( this.offset, true );
		this.offset += 4;
		return v;

	}

	i32() {

		const v = this.view.getInt32( this.offset, true );
		this.offset += 4;
		return v;

	}

	f32() {

		const v = this.view.getFloat32( this.offset, true );
		this.offset += 4;
		return v;

	}

	/** 取 n 个字节的副本（脱离原 buffer，避免被回收） */
	take( n ) {

		const out = this.bytes.slice( this.offset, this.offset + n );
		this.offset += n;
		return out;

	}

	/** 不复制，返回原 buffer 上的视图；用于一次性解码字符串 */
	peek( n ) {

		return this.bytes.subarray( this.offset, this.offset + n );

	}

	vec2() {

		return [ this.f32(), this.f32() ];

	}

	vec3() {

		return [ this.f32(), this.f32(), this.f32() ];

	}

	vec4() {

		return [ this.f32(), this.f32(), this.f32(), this.f32() ];

	}

	/** 读 count 个 f32，直接写进 Float32Array 的 offset 位置 */
	readInto( target, count ) {

		const v = this.view;
		let o = this.offset;

		for ( let i = 0; i < count; i ++ ) {

			target[ i ] = v.getFloat32( o, true );
			o += 4;

		}

		this.offset = o;

	}

	/**
	 * 读变长索引。
	 * @param {number} size 1 / 2 / 4
	 * @param {boolean} signed 顶点索引用无符号，其余用有符号
	 */
	index( size, signed = true ) {

		if ( size === 1 ) return signed ? this.i8() : this.u8();
		if ( size === 2 ) return signed ? this.i16() : this.u16();
		return this.i32();

	}

}

/** Shift-JIS 解码器（VMD / 早期 PMD 的字符串都是 SJIS） */
export const shiftJis = new TextDecoder( 'shift_jis' );

export const utf8 = new TextDecoder( 'utf-8' );

export const utf16le = new TextDecoder( 'utf-16le' );

/** 去掉 C 字符串的尾部 0 与多余的空白 */
export function cstr( decoder, bytes ) {

	let end = bytes.length;

	for ( let i = 0; i < bytes.length; i ++ ) {

		if ( bytes[ i ] === 0 ) {

			end = i;
			break;

		}

	}

	return decoder.decode( bytes.subarray( 0, end ) ).replace( /\0/g, '' ).trim();

}
