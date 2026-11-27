-- CREATE PAGES TABLE
CREATE TABLE IF NOT EXISTS pages (
  id SERIAL PRIMARY KEY,
  type_id INT,
  status_id INT,
  title VARCHAR(200),
  brief_description TEXT,
  targets TEXT,
  body TEXT,

  -- Configuration
  anonymously BOOLEAN DEFAULT FALSE,
  comments_disabled BOOLEAN DEFAULT FALSE,
  ratings_disabled BOOLEAN DEFAULT FALSE,
  links_disabled BOOLEAN, -- for public pages only

  url VARCHAR(200),
  cropped_photo_key VARCHAR(200),
  cropped_photo_url VARCHAR(200),
  photo_key VARCHAR(200),
  photo_url VARCHAR(200),
  user_id INT NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
  updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
  CONSTRAINT fk_user FOREIGN KEY (user_id) REFERENCES users(id),
  CONSTRAINT fk_page_types FOREIGN KEY (type_id) REFERENCES page_types(id),
  CONSTRAINT fk_page_status FOREIGN KEY (status_id) REFERENCES page_statuses(id)
);

-- Public pages live at /public-pages/:url, so their slugs must be unique among public pages
CREATE UNIQUE INDEX IF NOT EXISTS idx_pages_public_url ON pages (url)
  WHERE type_id = 2 AND status_id = 1;

-- Private pages live at /:username/:url, so their URLs only need to be unique per author
CREATE UNIQUE INDEX IF NOT EXISTS idx_pages_private_url ON pages (user_id, url)
  WHERE type_id = 1 AND status_id = 1;