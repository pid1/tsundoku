-- Books a reader has said they finished. A row is the reader's word, not a
-- percentage: back matter ends some books at 93%, and stopping at 100% is not
-- the same as being done. Later pushes from a device leave it alone, so an
-- e-reader that syncs once more on closing does not bring the book back.
CREATE TABLE finished_books (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id     TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  finished_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, book_id)
);
CREATE INDEX finished_books_book ON finished_books(book_id);

-- What a reader calls a device. Kept apart from progress_devices, whose
-- `device` is what the device calls itself and is overwritten by every push.
CREATE TABLE device_names (
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id  TEXT NOT NULL,
  name       TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, device_id)
);
