import { randomBytes, randomUUID } from 'node:crypto'
import { writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'

export const taskToken = () => 'bot_' + randomBytes(32).toString('base64url')

const schema = `
  CREATE TABLE bots (
    id TEXT PRIMARY KEY, position INTEGER NOT NULL, paused INTEGER DEFAULT 0, updated INTEGER, config TEXT NOT NULL
  );
  CREATE TABLE bot_tasks (
    id TEXT PRIMARY KEY, bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    project TEXT, token TEXT NOT NULL, archived INTEGER DEFAULT 0, suspended INTEGER DEFAULT 0,
    unread INTEGER DEFAULT 0, config TEXT NOT NULL, next INTEGER, checked INTEGER, checkpoint TEXT, result TEXT
  );
  CREATE INDEX tasks_by_bot ON bot_tasks(bot);
  CREATE TABLE bot_jobs (
    id TEXT PRIMARY KEY, bot TEXT NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
    task TEXT NOT NULL REFERENCES bot_tasks(id) ON DELETE CASCADE,
    created INTEGER, source TEXT, message TEXT, event TEXT, status TEXT, started INTEGER,
    finished INTEGER, response TEXT, error TEXT, profile TEXT, attempt TEXT, expires INTEGER,
    retry_key TEXT, UNIQUE(task,retry_key)
  );
  CREATE INDEX bot_history ON bot_jobs(task,created);
  CREATE INDEX bot_pending ON bot_jobs(status,created);
  CREATE TABLE bot_log (
    task TEXT REFERENCES bot_tasks(id) ON DELETE CASCADE, at INTEGER, result TEXT
  );
  CREATE INDEX task_log ON bot_log(task,at);
`

export function initializeBots({ db, data }) {
  const columns = db.prepare('PRAGMA table_info(bots)').all()
  if (columns.some(c => c.name === 'position')) return
  if (columns.length) {
    const backup = join(data, 'before-task-chats-' + Date.now() + '.sqlite')
    writeFileSync(backup,'',{flag:'wx',mode:0o600})
    try { db.prepare('VACUUM INTO ?').run(backup) }
    catch (error) { rmSync(backup,{force:true}); throw error }
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    if (columns.length) {
      db.exec(`
        DROP INDEX IF EXISTS tasks_by_bot; DROP INDEX IF EXISTS bot_history;
        DROP INDEX IF EXISTS bot_pending; DROP INDEX IF EXISTS task_log;
        ALTER TABLE bots RENAME TO old_bots;
        ALTER TABLE bot_jobs RENAME TO old_jobs;
        ALTER TABLE bot_tasks RENAME TO old_tasks;
        ALTER TABLE bot_log RENAME TO old_log;
      `)
    }
    db.exec(schema)
    if (columns.length) migrate(db)
    db.exec("DELETE FROM preferences WHERE key='botPosition'; COMMIT")
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function migrate(db) {
  let position = 0
  for (const row of db.prepare('SELECT * FROM old_bots ORDER BY updated DESC,rowid').all()) {
    const { webhook, ...config } = JSON.parse(row.config)
    db.prepare('INSERT INTO bots VALUES(?,?,?,?,?)').run(row.id, position++, row.paused, row.updated, JSON.stringify(config))
    const names = new Map()
    for (const t of db.prepare('SELECT * FROM old_tasks WHERE bot=? ORDER BY rowid').all(row.id)) {
      const { name } = JSON.parse(t.config)
      names.set(name, names.has(name) ? null : t.id)
      db.prepare(`INSERT INTO bot_tasks(id,bot,project,token,config,next,checked,checkpoint,result)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(t.id,row.id,row.project,taskToken(),t.config,t.next,t.checked,t.checkpoint,t.result)
    }
    const add = (name, enabled, token, archived = false) => {
      const id = randomUUID()
      const task = { name, enabled, trigger: 'webhook', webhook: enabled, service: 'none', message: '' }
      db.prepare('INSERT INTO bot_tasks(id,bot,project,token,config,archived) VALUES(?,?,?,?,?,?)')
        .run(id, row.id, row.project, token, JSON.stringify(task), Number(archived))
      return id
    }
    let incoming = webhook ? add('Webhook', true, row.token) : null
    let history
    for (const job of db.prepare('SELECT id,source,finished FROM old_jobs WHERE bot=? ORDER BY rowid').all(row.id)) {
      let task = !['user','webhook'].includes(job.source) && names.get(job.source)
      if (!task && (job.source === 'webhook' || !job.finished)) {
        incoming ??= add('Webhook', false, taskToken())
        task = incoming
      }
      if (!task) task = history ??= add('History', false, taskToken(), true)
      db.prepare(`INSERT INTO bot_jobs SELECT id,bot,?,created,source,message,event,status,started,
        finished,response,error,profile,attempt,expires,retry_key FROM old_jobs WHERE id=?`).run(task, job.id)
    }
    if (row.unread) db.prepare(`UPDATE bot_tasks SET unread=1 WHERE id=(
      SELECT task FROM bot_jobs WHERE bot=? ORDER BY created DESC LIMIT 1)`).run(row.id)
  }
  db.exec(`INSERT INTO bot_log SELECT * FROM old_log;
    DROP TABLE old_log; DROP TABLE old_jobs; DROP TABLE old_tasks; DROP TABLE old_bots;`)
}
