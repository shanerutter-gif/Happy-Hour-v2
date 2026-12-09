// Guards the profile header cleanup (Workstream B, 2026-12-08): the header's
// Messages button and ☰ menu are gone, and every destination they held is
// still reachable through its new path.
// Run: node tests/profile-header-cleanup.test.mjs
import { readFileSync } from 'node:fs';

let passed = 0, failed = 0; const failures = [];
const check = (n, c) => { if (c) passed++; else { failed++; failures.push(n); } };

const app = readFileSync('js/app.js', 'utf8');
const html = readFileSync('index.html', 'utf8');
const slice = (a, b) => { const i = app.indexOf(a); return i < 0 ? '' : app.slice(i, app.indexOf(b, i)); };

const render = slice("document.getElementById('profileContent').innerHTML = `", '${_pfHeaderHTML({');
check('profile header renders', render.includes('class="pf-header"'));
check('no Messages (DM) button in the profile header', !render.includes('openDmInbox') && !render.includes('pfDmBadge'));
check('no hamburger menu in the profile header', !render.includes('toggleProfileMenu') && !render.includes('pfDropdown') && !render.includes('pf-menu-anchor'));
check('back button kept', render.includes('aria-label="Back to Discover"'));

const settings = slice('function openProfileSettings() {', '  // Pre-fill bio and toggles');
check('Edit profile opens the Settings sheet', /class="pfb pfb--secondary" onclick="openProfileSettings\(\)"[^>]*>[\s\S]{0,1600}Edit profile<\/button>/.test(app));
check('Settings: Dark mode toggle', settings.includes('id="setDarkCb"') && settings.includes('toggleTheme()') && settings.includes('Dark mode'));
check('Settings: change profile photo', settings.includes('id="setPhotoBtn"') && settings.includes('pickProfilePhoto()'));
check('Settings: change header photo', settings.includes('id="setHeaderBtn"') && settings.includes('pickHeaderPhoto()'));
check('Settings: alert prefs', settings.includes('alertPrefsToggleHTML('));
check('Settings: sign out', settings.includes('authSignOut()'));
check('Settings: delete account', settings.includes('doDeleteAccount()'));
check('Settings: manual referral code modal still reachable', settings.includes('openReferralCodeEntry()'));
check('photo pickers still target the profile page inputs', app.includes('id="profilePhotoInput"') && app.includes('id="headerPhotoInput"'));

check('Share Spotd: Invite friends card share + header Invite friends button', app.includes('id="rpShareBtn" onclick="openReferralShareSheet()"') && /pfb--primary" onclick="openReferralShareSheet\(\)">Invite friends/.test(app));
check('DM inbox: Share tab header Messages button', /id="socialDmBtn"|onclick="openDmInbox\(\)" title="Messages" id="socialDmBtn"/.test(html) && html.includes('onclick="openDmInbox()"'));
check('DM unread badge still updates the Share tab dot', /function dmUpdateBadge[\s\S]*?socialDmDot/.test(app));

console.log(`profile-header-cleanup: ${passed} passed, ${failed} failed`);
if (failed) { console.error(failures.map(f => '  ✗ ' + f).join('\n')); process.exit(1); }
