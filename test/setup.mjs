import { register } from 'node:module';

// 把 'three' 指到本机上的 three 构建（默认取 %TEMP%\threeref\three.module.js，
// 也可以用环境变量 THREE_MODULE 指定）。
register( './hooks.mjs', import.meta.url );
