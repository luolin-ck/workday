import path from 'node:path';
import fs from 'node:fs/promises';
import type {DatabaseSync} from 'node:sqlite';
import type {MeetingRecord,MeetingHeader,MeetingTurn} from '../../shared/meeting-records';

// Private text-only database, never part of Store's backup or search tables.
export class MeetingDatabase {
  private constructor(private db:DatabaseSync){}
  static async open(directory:string){
    await fs.mkdir(directory,{recursive:true,mode:0o700});
    const file=path.join(directory,'records.sqlite');
    await (await fs.open(file,'a',0o600)).close();
    const {DatabaseSync}=process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
    const db=new DatabaseSync(file);
    db.exec(`PRAGMA secure_delete=ON;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS preferences(key TEXT PRIMARY KEY, value INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS meetings(id TEXT PRIMARY KEY, header TEXT NOT NULL, metadata TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS turns(id TEXT PRIMARY KEY, meeting TEXT REFERENCES meetings(id) ON DELETE CASCADE,
          start INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS by_time ON turns(meeting,start);`);
    return new MeetingDatabase(db);
  }
  get autoMinutes(){
    const row=this.db.prepare("SELECT value FROM preferences WHERE key='autoMinutes'").get();
    return row===undefined||row.value===1;
  }
  set autoMinutes(enabled:boolean){
    this.db.prepare("INSERT OR REPLACE INTO preferences(key,value) VALUES('autoMinutes',?)").run(Number(enabled));
  }
  headers():MeetingHeader[]{
    return this.db.prepare('SELECT header FROM meetings ORDER BY rowid DESC').all().map(row=>JSON.parse(String(row.header)));
  }
  read(id:string):MeetingRecord|undefined{
    const row=this.db.prepare('SELECT * FROM meetings WHERE id=?').get(id);
    if(!row)return;
    const turns=this.db.prepare('SELECT data FROM turns WHERE meeting=? ORDER BY start,rowid').all(id).map(t=>JSON.parse(String(t.data)));
    return {...JSON.parse(String(row.header)),...JSON.parse(String(row.metadata)),turns};
  }
  save(record:MeetingRecord,changed:MeetingTurn[]=[],removed:string[]=[]){
    const {names,minutes,minutesStale,minutesError,reviewIncomplete,generating,turns,...header}=record;
    this.db.exec('BEGIN IMMEDIATE');
    try{
      this.db.prepare(`INSERT INTO meetings(id,header,metadata) VALUES (?,?,?)
        ON CONFLICT(id) DO UPDATE SET header=excluded.header,metadata=excluded.metadata`)
        .run(record.id,JSON.stringify(header),JSON.stringify({names,minutes,minutesStale,minutesError,reviewIncomplete}));
      const write=this.db.prepare(`INSERT INTO turns(id,meeting,start,data) VALUES (?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET data=excluded.data`);
      for(const t of changed)write.run(t.id,record.id,t.startMs,JSON.stringify(t));
      for(const id of removed)this.db.prepare('DELETE FROM turns WHERE meeting=? AND id=?').run(record.id,id);
      this.db.exec('COMMIT');
      return header;
    }catch(e){this.db.exec('ROLLBACK');throw e}
  }
  remove(id:string){this.db.prepare('DELETE FROM meetings WHERE id=?').run(id)}
  close(){this.db.close()}
}
