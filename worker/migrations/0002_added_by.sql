-- ID of the friend who added the place. It is empty for places of the owner, including all from before this column.
ALTER TABLE places ADD COLUMN added_by TEXT;
