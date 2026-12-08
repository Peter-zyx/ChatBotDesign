import {test} from 'node:test';
import assert from 'node:assert/strict';
import {translate} from '../public/i18n.js';

test('UI messages translate without changing unknown text or protocol values',()=>{
 assert.equal(translate('准备就绪','en'),'Ready');
 assert.equal(translate('准备就绪','zh'),'准备就绪');
 assert.equal(translate('  发送 ↗  ','en'),'  Send ↗  ');
 assert.equal(translate('用户自己输入的内容','en'),'用户自己输入的内容');
 assert.equal(translate('MM_CONFIG_OK','en'),'MM_CONFIG_OK');
});
test('live status templates preserve device/account values',()=>{
 assert.equal(translate('12 / 60 秒','en'),'12 / 60 sec');
 assert.equal(translate('实机已回报：正在聆听','en'),'Device confirmed: Listening');
 assert.equal(translate('测试账户 · 正在使用 ChatGPT 套餐','en'),'测试账户 · Using ChatGPT plan');
 assert.equal(translate('Wi-Fi 已连接（192.168.1.2），电脑服务未连通（HTTP 503）','en'),'Wi-Fi connected (192.168.1.2); computer service unavailable (HTTP 503)');
 assert.equal(translate('登录未完成：请求失败','en'),'Sign-in incomplete: Request failed');
});
