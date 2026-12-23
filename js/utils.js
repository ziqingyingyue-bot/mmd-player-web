// 通用小工具 + 本地文件虚拟文件系统

export const clamp = ( v, a, b ) => Math.min( b, Math.max( a, v ) );

export function fmtTime( s ) {
	if ( ! isFinite( s ) || s < 0 ) s = 0;
	const m = Math.floor( s / 60 );
	const sec = s - m * 60;
	return String( m ).padStart( 2, '0' ) + ':' + sec.toFixed( 1 ).padStart( 4, '0' );
}

export const RE_MODEL = /\.(pmx|pmd)$/i;
export const RE_VMD = /\.vmd$/i;
export const RE_AUDIO = /\.(mp3|wav|ogg|m4a|aac|flac|opus)$/i;

/**
 * 把“文件夹选择”得到的 FileList 变成可被 LoadingManager 解析的虚拟路径表。
 * 用法：manager.setURLModifier( fs.modifier )，模型用 fs.urlForModel() 传入 loader。
 *
 * - 键统一小写、去前导斜杠；命中顺序：完整相对路径 → 去掉第一段目录 → 仅文件名
 * - 贴图请求（tex/body.png）就这样被重定向到 blob: URL
 */
export function makeVirtualFS( fileList ) {

	const map = new Map();      // 'tex/body.png' -> File
	const byBase = new Map();   // 'body.png'     -> File
	const urls = new Map();     // File -> blob URL
	const modelFiles = [];

	for ( const f of Array.from( fileList || [] ) ) {

		const rel = ( f.webkitRelativePath || f.name ).replace( /\\/g, '/' );
		map.set( rel.toLowerCase(), f );

		const base = rel.split( '/' ).pop().toLowerCase();
		if ( ! byBase.has( base ) ) byBase.set( base, f );

		if ( RE_MODEL.test( f.name ) ) modelFiles.push( f );

	}

	// 选层级最浅的那个模型文件
	modelFiles.sort( ( a, b ) => {
		const da = ( a.webkitRelativePath || a.name ).split( '/' ).length;
		const db = ( b.webkitRelativePath || b.name ).split( '/' ).length;
		return da - db || a.name.length - b.name.length;
	} );

	const urlForFile = ( f ) => {
		let u = urls.get( f );
		if ( ! u ) { u = URL.createObjectURL( f ); urls.set( f, u ); }
		return u;
	};

	const lookup = ( raw ) => {

		let p = String( raw ).split( '?' )[ 0 ].split( '#' )[ 0 ].replace( /\\/g, '/' );
		p = p.replace( /^[a-z]+:\/\/[^/]+\//i, '' );   // 去掉 origin
		p = p.replace( /^\.\//, '' ).replace( /^\/+/, '' );
		if ( p.startsWith( '__vfs__/' ) ) p = p.slice( 8 );

		const low = p.toLowerCase();

		// 1. 完整相对路径
		if ( map.has( low ) ) return urlForFile( map.get( low ) );

		// 2. 去掉第一段目录（模型文件夹名）
		const cut = low.indexOf( '/' );
		if ( cut > 0 && map.has( low.slice( cut + 1 ) ) ) return urlForFile( map.get( low.slice( cut + 1 ) ) );

		// 3. 后缀匹配：/tex/body.png
		const suffix = '/' + low;
		for ( const [ k, v ] of map ) {

			if ( k.endsWith( suffix ) ) return urlForFile( v );

		}

		// 4. 只按文件名
		const base = low.split( '/' ).pop();
		if ( byBase.has( base ) ) return urlForFile( byBase.get( base ) );

		return null;

	};

	const fs = {

		modelFile: modelFiles[ 0 ] || null,
		modelFiles,

		modifier( url ) {
			const hit = lookup( url );
			return hit || url;
		},

		// 模型用一个带扩展名的虚拟路径喂给 loader，让它走 .pmx 分支
		urlForModel() {
			if ( ! this.modelFile ) return null;
			return './__vfs__/' + this.modelFile.name;
		},

		urlFor( file ) { return urlForFile( file ); },

		dispose() {
			for ( const u of urls.values() ) URL.revokeObjectURL( u );
			urls.clear();
		}

	};

	return fs;

}

export function readAsBlobURL( file ) {
	return URL.createObjectURL( file );
}

/**
 * 从 URL 里推断资源目录：'a/b/miku.pmx' -> 'a/b/'
 */
export function dirOf( url ) {
	const s = String( url ).split( '?' )[ 0 ].split( '#' )[ 0 ];
	const i = s.lastIndexOf( '/' );
	return i < 0 ? '' : s.slice( 0, i + 1 );
}

export function downloadDataURL( name, dataURL ) {
	const a = document.createElement( 'a' );
	a.href = dataURL;
	a.download = name;
	a.click();
}
