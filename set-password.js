'use strict';
// ตั้งรหัสผ่านผู้จัด: node set-password.js  (พิมพ์รหัสแล้ว Enter) แล้ว restart service
// เขียน ADMIN_PASS_HASH ลง .env ให้เลย — รับ stdin ได้ทั้งพิมพ์เองและ pipe (printf "รหัส\n" | node set-password.js)
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const envPath = path.join(__dirname, '.env');
const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout, terminal: false });
rl.question('รหัสผ่านผู้จัดใหม่: ', (line) => {
  rl.close();
  const pw = String(line).replace(/\r?\n$/, '').trim();
  if (pw.length < 6) { console.error('\nรหัสต้องยาวอย่างน้อย 6 ตัว'); process.exit(1); }
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64);
  const out = `ADMIN_PASS_HASH=${salt.toString('hex')}:${hash.toString('hex')}`;
  let env = ''; try { env = fs.readFileSync(envPath, 'utf8'); } catch {}
  env = env.split('\n').filter((l) => !l.startsWith('ADMIN_PASS_HASH=')).join('\n').replace(/\n*$/, '\n') + out + '\n';
  fs.writeFileSync(envPath, env, { mode: 0o600 });
  console.log('\nบันทึกลง .env แล้ว → restart: systemctl --user restart runops');
  process.exit(0);
});
