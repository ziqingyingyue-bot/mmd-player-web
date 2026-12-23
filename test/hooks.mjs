import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

function resolveThree() {

	const fromEnv = process.env.THREE_MODULE;

	if ( fromEnv && existsSync( fromEnv ) ) return pathToFileURL( fromEnv ).href;

	const temp = process.env.TEMP || process.env.TMP || '/tmp';
	const guess = join( temp, 'threeref', 'three.module.js' );

	if ( existsSync( guess ) ) return pathToFileURL( guess ).href;

	throw new Error(
		'找不到 three 构建：设置环境变量 THREE_MODULE 指向 build/three.module.js（测试用，不影响浏览器运行）'
	);

}

let threeURL = null;

export async function resolve( specifier, context, nextResolve ) {

	if ( specifier === 'three' ) {

		if ( ! threeURL ) threeURL = resolveThree();
		return { url: threeURL, shortCircuit: true };

	}

	return nextResolve( specifier, context );

}
