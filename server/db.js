// Zugriff auf PostgreSQL.
import pg from 'pg';

// Datumswerte als 'YYYY-MM-DD' belassen (keine Zeitzonen-Umrechnung), Zahlen als Zahlen liefern.
pg.types.setTypeParser(1082, v => v);
pg.types.setTypeParser(1700, v => Number(v));
pg.types.setTypeParser(20, v => Number(v));

function wrap(runner) {
  return {
    query: (text, params) => runner.query(text, params),
    async one(text, params) {
      const r = await runner.query(text, params);
      return r.rows[0] || null;
    },
    async many(text, params) {
      const r = await runner.query(text, params);
      return r.rows;
    }
  };
}

/** Reiht Abfragen auf einer einzelnen Verbindung hintereinander ein (nötig, wenn in einer Transaktion parallel abgefragt wird). */
function serial(client) {
  let tail = Promise.resolve();
  return {
    query(text, params) {
      const run = tail.then(() => client.query(text, params));
      tail = run.catch(() => {});
      return run;
    }
  };
}

export function createDb(connectionString) {
  const pool = new pg.Pool({ connectionString, max: 10 });
  pool.on('error', err => console.error('Datenbankverbindung:', err.message));
  return {
    ...wrap(pool),
    pool,
    /** Führt fn in einer Transaktion aus. fn erhält dieselben Abfragefunktionen (query, one, many). */
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(wrap(serial(client)));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },
    end: () => pool.end()
  };
}
