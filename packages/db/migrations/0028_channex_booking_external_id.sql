-- Persist Channex booking identifiers separately from iCal UIDs.
ALTER TABLE bookings
  ADD COLUMN IF NOT EXISTS external_id text;

CREATE UNIQUE INDEX IF NOT EXISTS bookings_org_external_id_idx
  ON bookings (organization_id, external_id)
  WHERE source = 'channex' AND external_id IS NOT NULL;
