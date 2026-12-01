CREATE TABLE customers (
  id            text PRIMARY KEY,
  name          text NOT NULL,
  monthly_cents integer NOT NULL,
  started_on    date NOT NULL
);

CREATE TABLE invoices (
  id          bigserial PRIMARY KEY,
  customer_id text NOT NULL REFERENCES customers (id),
  period      text NOT NULL,
  currency    text NOT NULL,
  total_cents integer NOT NULL,
  status      text NOT NULL DEFAULT 'open',
  paid_at     timestamptz,
  UNIQUE (customer_id, period)
);
