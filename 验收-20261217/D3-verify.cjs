const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[2], { readOnly:true });
console.log('user_version=', db.prepare('PRAGMA user_version').get().user_version,
 'kp_note=', db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='kp_note'").get().n,
 'kp_relation=', db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='kp_relation'").get().n,
 'courses=', db.prepare('SELECT COUNT(*) n FROM course').get().n,
 'chat_time_reliable_0=', db.prepare('SELECT COUNT(*) n FROM chat_message WHERE time_reliable=0').get().n);
db.close();
