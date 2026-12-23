/**
 * 路径拼接工具。
 *
 * three r130 的 LoaderUtils 只有 decodeText / extractUrlBase，
 * 没有后来的 resolveURL，所以这里自己实现一份（并且要能处理 blob: / data: 绝对地址）。
 */

const ABSOLUTE = /^(?:[a-z]+:)?\/\//i;

export function extractBaseUrl( url ) {

	const index = url.lastIndexOf( '/' );
	if ( index === - 1 ) return './';
	return url.substr( 0, index + 1 );

}

export function isAbsoluteUrl( url ) {

	return ABSOLUTE.test( url ) || url.startsWith( 'blob:' ) || url.startsWith( 'data:' );

}

/** 把相对路径接到 base 上，base 为空就原样返回 */
export function resolveUrl( url, base ) {

	if ( ! url ) return '';
	if ( isAbsoluteUrl( url ) ) return url;

	if ( ! base ) return url;
	if ( base.endsWith( '/' ) ) return base + url;

	return base + '/' + url;

}

/** PMX 里贴图路径常用反斜杠，也可能带 ./ 前缀 */
export function normalizeTextureName( name ) {

	return String( name || '' )
		.replace( /\\/g, '/' )
		.replace( /^\.\//, '' );

}
