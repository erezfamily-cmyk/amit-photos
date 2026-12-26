-- duplicate_of: on a hidden duplicate photo (published=0), the id of the copy that stays.
-- /photo/{id}, /learn/{id} and the gallery's ?photo= deep link follow it, so old Pinterest
-- pins and posts that link to the hidden copy still open the photo.
-- Additive: a nullable column, changes no data. SQLite has no ADD COLUMN IF NOT EXISTS: run once.

ALTER TABLE photos ADD COLUMN duplicate_of TEXT;
