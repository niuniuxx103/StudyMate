const { DatabaseSync } = require('node:sqlite');
const file = process.argv[2];
const db = new DatabaseSync(file);
db.exec('DROP TABLE IF EXISTS kp_relation');
db.exec('DROP TABLE IF EXISTS kp_note');
db.exec('PRAGMA user_version = 19');
console.log('now=', db.prepare('PRAGMA user_version').get().user_version, 'tables_has_kp_note=', db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name IN ('kp_note','kp_relation')").get().n);
db.close();
