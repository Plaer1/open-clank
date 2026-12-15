-- Run on a stopped copy of app.db. Existing events have no known source zone.
BEGIN IMMEDIATE;
ALTER TABLE calendar_events ADD COLUMN tzid VARCHAR;
COMMIT;
