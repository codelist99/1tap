import pg from "pg";

const pool = process.env.DATABASE_URL ? new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5, ssl: process.env.RENDER ? false : { rejectUnauthorized: false } }) : null;
export const dbReady = Boolean(pool);
export const query = (text, values = []) => {
  if (!pool) throw new Error("Database is not configured");
  return pool.query(text, values);
};

export async function initializeDatabase() {
  if (!pool) return;
  await query(`CREATE TABLE IF NOT EXISTS leads (
    id BIGSERIAL PRIMARY KEY, first_name TEXT NOT NULL DEFAULT '', last_name TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'checkout',
    aff_id TEXT NOT NULL DEFAULT '', c1 TEXT NOT NULL DEFAULT '', c2 TEXT NOT NULL DEFAULT '', c3 TEXT NOT NULL DEFAULT '', c4 TEXT NOT NULL DEFAULT '', c5 TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await query(`CREATE UNIQUE INDEX IF NOT EXISTS leads_email_unique ON leads(LOWER(email))`);
  await query(`CREATE TABLE IF NOT EXISTS orders (
    id BIGSERIAL PRIMARY KEY, lead_id BIGINT REFERENCES leads(id), invoice TEXT UNIQUE NOT NULL,
    transaction_id TEXT NOT NULL DEFAULT '', amount NUMERIC(10,2) NOT NULL, status TEXT NOT NULL DEFAULT 'processing',
    response_code TEXT NOT NULL DEFAULT '', response_message TEXT NOT NULL DEFAULT '', add_ons JSONB NOT NULL DEFAULT '[]',
    ip_address TEXT NOT NULL DEFAULT '', email_status TEXT NOT NULL DEFAULT '', email_id TEXT NOT NULL DEFAULT '', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`);
  await query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS email_status TEXT NOT NULL DEFAULT ''`);
  await query(`ALTER TABLE orders ADD COLUMN IF NOT EXISTS email_id TEXT NOT NULL DEFAULT ''`);
  await query(`CREATE INDEX IF NOT EXISTS orders_updated_idx ON orders(updated_at DESC)`);
}

export async function upsertLead(input) {
  const result = await query(`INSERT INTO leads(first_name,last_name,email,phone,source,aff_id,c1,c2,c3,c4,c5)
    VALUES($1,$2,LOWER($3),$4,$5,$6,$7,$8,$9,$10,$11)
    ON CONFLICT(LOWER(email)) DO UPDATE SET first_name=COALESCE(NULLIF(EXCLUDED.first_name,''),leads.first_name),last_name=COALESCE(NULLIF(EXCLUDED.last_name,''),leads.last_name),phone=COALESCE(NULLIF(EXCLUDED.phone,''),leads.phone),source=EXCLUDED.source,aff_id=COALESCE(NULLIF(EXCLUDED.aff_id,''),leads.aff_id),c1=COALESCE(NULLIF(EXCLUDED.c1,''),leads.c1),c2=COALESCE(NULLIF(EXCLUDED.c2,''),leads.c2),c3=COALESCE(NULLIF(EXCLUDED.c3,''),leads.c3),c4=COALESCE(NULLIF(EXCLUDED.c4,''),leads.c4),c5=COALESCE(NULLIF(EXCLUDED.c5,''),leads.c5),updated_at=NOW()
    RETURNING *`, [input.firstName || "", input.lastName || "", input.email, input.phone || "", input.source || "checkout", input.affId || "", input.c1 || "", input.c2 || "", input.c3 || "", input.c4 || "", input.c5 || ""]);
  return result.rows[0];
}
