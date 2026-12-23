import * as THREE from 'three';

import { Viewer } from './viewer.js';
import { MmdStage } from './mmd.js';
import { UI } from './ui.js';

const host = document.getElementById( 'stage' );
const msg = document.getElementById( 'hudMsg' );

async function boot() {

	// 1. Ammo（物理）：拿不到就退化成纯骨骼动画，不影响播放
	let physicsAvailable = false;

	if ( typeof window.Ammo === 'function' ) {

		try {

			await window.Ammo();
			physicsAvailable = true;

		} catch ( e ) {

			console.warn( 'Ammo 初始化失败，物理关闭', e );

		}

	}

	// 2. 舞台 + MMD
	const viewer = new Viewer( host );
	const stage = new MmdStage( viewer, { physicsAvailable } );
	const ui = new UI( viewer, stage );

	// 3. 主循环
	const clock = new THREE.Clock();

	function animate() {

		requestAnimationFrame( animate );

		const dt = Math.min( clock.getDelta(), 0.1 );

		stage.tick( dt );
		viewer.render( dt );

	}

	animate();

	msg.textContent = physicsAvailable
		? '拖一个 PMX 文件夹进来（含贴图）'
		: '拖一个 PMX 文件夹进来（物理未启用）';

	// 调试入口
	window.mmd = { viewer, stage, ui };

}

window.addEventListener( 'error', ( e ) => {

	console.error( e.error || e.message );
	msg.textContent = '出错：' + ( e.message || '未知错误' );

} );

window.addEventListener( 'unhandledrejection', ( e ) => {

	console.error( e.reason );
	msg.textContent = '出错：' + ( e.reason && e.reason.message ? e.reason.message : e.reason );

} );

boot().catch( ( err ) => {

	console.error( err );
	msg.textContent = '启动失败：' + ( err && err.message ? err.message : err );

} );
