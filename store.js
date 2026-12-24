import { DatabaseSync } from "node:sqlite";
export class Store {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
 PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS readings(host TEXT,t INTEGER,cpu REAL,memory REAL,disk REAL);
 CREATE INDEX IF NOT EXISTS readings_t ON readings(t);
 CREATE TABLE IF NOT EXISTS buckets(host TEXT,t INTEGER,span INTEGER,cpu REAL,memory REAL,disk REAL,n INTEGER,PRIMARY KEY(host,t,span));
 CREATE TABLE IF NOT EXISTS audit(t INTEGER,name TEXT,result TEXT);
 CREATE TABLE IF NOT EXISTS checks(t INTEGER,name TEXT,ok INTEGER);
 CREATE TABLE IF NOT EXISTS incidents(host TEXT PRIMARY KEY,since INTEGER,sent INTEGER);
 CREATE TABLE IF NOT EXISTS used(step INTEGER PRIMARY KEY);
 `);
  }
  log(name, result) {
    this.db
      .prepare("INSERT INTO audit VALUES(?,?,?)")
      .run(Date.now(), name, result);
  }
  record(host, m, t = Date.now()) {
    for (const key of ["cpu", "memory", "disk"])
      if (!Number.isFinite(m[key]) || m[key] < 0 || m[key] > 100)
        throw Error("Invalid reading");
    this.db
      .prepare("INSERT INTO readings VALUES(?,?,?,?,?)")
      .run(host, t, m.cpu, m.memory, m.disk);
  }
  rollup(now = Date.now()) {
    const minute = 60000,
      hour = 60 * minute,
      day = 24 * hour;
    const rawEnd = Math.floor((now - day) / minute) * minute;
    const minuteEnd = Math.floor((now - 30 * day) / hour) * hour;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.exec(`
 INSERT OR REPLACE INTO buckets SELECT host,t/60000*60000,60000,AVG(cpu),AVG(memory),AVG(disk),COUNT(*) FROM readings WHERE t<${rawEnd} GROUP BY host,t/60000;
 DELETE FROM readings WHERE t<${rawEnd};
 INSERT OR REPLACE INTO buckets SELECT host,t/3600000*3600000,3600000,SUM(cpu*n)/SUM(n),SUM(memory*n)/SUM(n),SUM(disk*n)/SUM(n),SUM(n) FROM buckets WHERE span=60000 AND t<${minuteEnd} GROUP BY host,t/3600000;
 DELETE FROM buckets WHERE span=60000 AND t<${minuteEnd};
 DELETE FROM checks WHERE t<${now - 30 * day};
 DELETE FROM used WHERE step<${Math.floor(now / 30000) - 2};
 COMMIT`);
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  async alert(host, disk, policy, notify, now = Date.now()) {
    const db = this.db;
    if (disk < policy.threshold) {
      db.prepare("DELETE FROM incidents WHERE host=?").run(host);
      return;
    }
    db.prepare("INSERT OR IGNORE INTO incidents VALUES(?,?,0)").run(host, now);
    const incident = db
      .prepare("SELECT * FROM incidents WHERE host=?")
      .get(host);
    const hour = new Date(now).getUTCHours();
    if (
      policy.quiet?.includes(hour) ||
      incident.sent ||
      now - Number(incident.since) < policy.duration
    )
      return;
    db.prepare("UPDATE incidents SET sent=1 WHERE host=?").run(host);
    try {
      await notify(host + " disk at " + disk + "%");
      this.log(host, "disk alert");
    } catch {
      db.prepare("UPDATE incidents SET sent=0 WHERE host=? AND since=?").run(
        host,
        incident.since,
      );
      this.log(host, "delivery failure");
    }
  }
}
