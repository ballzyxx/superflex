'use strict';

const DefaultSettings = {
	enabled: true,
	height: 350,
	hotkey: '',                // game hotkey (AutoHotkey key name), '' = off
	hotkeyMode: 'toggle',      // toggle: each press switches on/off; hold: on only while held
	ahkPath: '%ProgramFiles%\\AutoHotkey\\v2\\AutoHotkey64.exe',
	uiHotkey: 'Control+Shift+I', // opens / closes the window, '' = off
	uiX: null,
	uiY: null,
	uiWidth: 460,
	uiHeight: 880,
	showIndicator: true,       // 1.2.0: buff icon only you see while SuperFlex is on
	indicatorAbnormalityId: 99070034, // Feather Fall
	instant: true,             // 1.3.0: tell the server at once in any state (skills, knockdowns, after pulls)
	stand: true,               // 1.4.0: a stop after each run / walk message, so the server keeps you up while you run
};

const okKey = v => typeof v === 'string' && v.length <= 40 && /^[A-Za-z0-9_+^!#*~$<>& -]*$/.test(v) && !v.includes('::');
const okAccel = v => typeof v === 'string' && /^[A-Za-z0-9+]{0,40}$/.test(v);

module.exports = function MigrateSettings(fromVer, toVer, settings) {
	const out = JSON.parse(JSON.stringify(DefaultSettings));
	if (fromVer === null || !settings || typeof settings !== 'object') return out;
	// settings without a version or from an older version: keep the values that make sense, defaults for the rest
	if (typeof settings.enabled === 'boolean') out.enabled = settings.enabled;
	const h = Math.round(Number(settings.height));
	if (Number.isFinite(h) && h >= 1 && h <= 2000) out.height = h;
	if (okKey(settings.hotkey)) out.hotkey = settings.hotkey.trim();
	if (settings.hotkeyMode === 'toggle' || settings.hotkeyMode === 'hold') out.hotkeyMode = settings.hotkeyMode;
	if (typeof settings.ahkPath === 'string' && settings.ahkPath.trim() && settings.ahkPath.length <= 260 && !/[\r\n"]/.test(settings.ahkPath)) out.ahkPath = settings.ahkPath.trim();
	if (okAccel(settings.uiHotkey)) out.uiHotkey = settings.uiHotkey;
	for (const k of ['uiX', 'uiY']) if (Number.isFinite(settings[k])) out[k] = Math.round(settings[k]);
	for (const k of ['uiWidth', 'uiHeight']) if (Number.isFinite(settings[k]) && settings[k] >= 300 && settings[k] <= 4000) out[k] = Math.round(settings[k]);
	if (typeof settings.showIndicator === 'boolean') out.showIndicator = settings.showIndicator;
	if (typeof settings.instant === 'boolean') out.instant = settings.instant;
	if (typeof settings.stand === 'boolean') out.stand = settings.stand;
	if (Number.isInteger(settings.indicatorAbnormalityId) && settings.indicatorAbnormalityId >= 1 && settings.indicatorAbnormalityId <= 0x7fffffff) out.indicatorAbnormalityId = settings.indicatorAbnormalityId;
	return out;
};
