-- Urlaubskalender: Grundschema

CREATE TABLE settings (
  key   text PRIMARY KEY,
  value jsonb NOT NULL
);

-- Hochgeladene Dateien (Firmenlogo)
CREATE TABLE assets (
  key        text PRIMARY KEY,
  mime       text NOT NULL,
  data       bytea NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE locations (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       text NOT NULL,
  state      text NOT NULL CHECK (state IN ('BW','BY','BE','BB','HB','HH','HE','MV','NI','NW','RP','SL','SN','ST','SH','TH')),
  options    jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX locations_name_key ON locations (lower(name));

CREATE TABLE departments (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       text NOT NULL,
  min_staff  integer NOT NULL DEFAULT 0 CHECK (min_staff >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX departments_name_key ON departments (lower(name));

CREATE TABLE users (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  email         text NOT NULL,
  first_name    text NOT NULL,
  last_name     text NOT NULL,
  password_hash text,
  oidc_sub      text,
  is_admin      boolean NOT NULL DEFAULT false,
  active        boolean NOT NULL DEFAULT true,
  department_id bigint REFERENCES departments(id) ON DELETE SET NULL,
  location_id   bigint REFERENCES locations(id) ON DELETE SET NULL,
  locale        text NOT NULL DEFAULT 'de' CHECK (locale IN ('de','en')),
  theme         text NOT NULL DEFAULT 'light' CHECK (theme IN ('light','dark')),
  -- Standard-Sichtbarkeit der eigenen Abwesenheiten: Art / nur „abwesend“ / verborgen
  vis_dept      text NOT NULL DEFAULT 'type' CHECK (vis_dept IN ('type','busy','hidden')),
  vis_company   text NOT NULL DEFAULT 'busy' CHECK (vis_company IN ('type','busy','hidden')),
  -- E-Mail: Änderungen durch die Teamleitung an meinen Einträgen / Einträge meiner Abteilung (Teamleitung)
  notify_own    boolean NOT NULL DEFAULT true,
  notify_dept   boolean NOT NULL DEFAULT true,
  ical_token    text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));
CREATE UNIQUE INDEX users_oidc_sub_key ON users (oidc_sub) WHERE oidc_sub IS NOT NULL;
CREATE UNIQUE INDEX users_ical_token_key ON users (ical_token);
CREATE INDEX users_department_idx ON users (department_id);

CREATE TABLE department_leads (
  department_id bigint NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (department_id, user_id)
);

-- Jahresanspruch je Benutzer; fehlt ein Jahr, gilt der Anspruch des letzten vorhandenen Jahres.
CREATE TABLE entitlements (
  user_id    bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  year       integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  days       numeric(4,1) NOT NULL CHECK (days >= 0 AND days <= 366),
  correction numeric(4,1) NOT NULL DEFAULT 0 CHECK (correction BETWEEN -366 AND 366),
  note       text NOT NULL DEFAULT '',
  PRIMARY KEY (user_id, year)
);

CREATE TABLE absences (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id       bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type          text NOT NULL CHECK (type IN ('vacation','sick','homeoffice','business_trip','special_leave','overtime')),
  start_date    date NOT NULL,
  end_date      date NOT NULL,
  start_half    boolean NOT NULL DEFAULT false,  -- erster Tag erst ab Mittag
  end_half      boolean NOT NULL DEFAULT false,  -- letzter Tag nur bis Mittag
  substitute_id bigint REFERENCES users(id) ON DELETE SET NULL,
  vis_dept      text NOT NULL CHECK (vis_dept IN ('type','busy','hidden')),
  vis_company   text NOT NULL CHECK (vis_company IN ('type','busy','hidden')),
  created_by    bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date),
  CHECK (NOT (start_date = end_date AND start_half AND end_half))
);
CREATE INDEX absences_user_idx ON absences (user_id, start_date, end_date);
CREATE INDEX absences_range_idx ON absences (start_date, end_date);

-- Urlaubssperren (department_id NULL = firmenweit)
CREATE TABLE blocks (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          text NOT NULL,
  start_date    date NOT NULL,
  end_date      date NOT NULL,
  department_id bigint REFERENCES departments(id) ON DELETE CASCADE,
  created_by    bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);

-- Betriebsferien (department_id NULL = firmenweit)
CREATE TABLE company_holidays (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name          text NOT NULL,
  start_date    date NOT NULL,
  end_date      date NOT NULL,
  department_id bigint REFERENCES departments(id) ON DELETE CASCADE,
  created_by    bigint REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);

-- Änderungsprotokoll. Namen werden mitgespeichert, damit Einträge lesbar bleiben, wenn ein Benutzer gelöscht wird.
CREATE TABLE audit_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at            timestamptz NOT NULL DEFAULT now(),
  actor_id      bigint REFERENCES users(id) ON DELETE SET NULL,
  actor_name    text NOT NULL,
  action        text NOT NULL,
  subject_id    bigint REFERENCES users(id) ON DELETE SET NULL,
  subject_name  text,
  department_id bigint REFERENCES departments(id) ON DELETE SET NULL,
  details       jsonb NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_log_dept_idx ON audit_log (department_id, id DESC);

CREATE TABLE sessions (
  id           text PRIMARY KEY,   -- SHA-256 des Sitzungs-Tokens
  user_id      bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions (user_id);

-- Einmal-Links zum Setzen des Passworts (Einladung, Zurücksetzen)
CREATE TABLE password_tokens (
  id         text PRIMARY KEY,     -- SHA-256 des Tokens
  user_id    bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL CHECK (kind IN ('invite','reset')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz
);

-- Ausgehende E-Mails mit Wiederholungsversuchen
CREATE TABLE mail_outbox (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  to_addr     text NOT NULL,
  subject     text NOT NULL,
  body        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  attempts    integer NOT NULL DEFAULT 0,
  next_try_at timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz,
  last_error  text
);
CREATE INDEX mail_outbox_pending_idx ON mail_outbox (next_try_at) WHERE sent_at IS NULL;
