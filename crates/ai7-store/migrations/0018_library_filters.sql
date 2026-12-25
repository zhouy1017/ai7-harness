-- 本社库：按作者、责编、书系筛选用的索引，和列出能选哪些。

CREATE INDEX book_people_by_role ON book_people (role, person, book);
-- 旧库带来的一段文字，按原样筛。
CREATE INDEX book_credits_by_authors ON book_credits (authors, book);
CREATE INDEX book_credits_by_editors ON book_credits (editors, book);
CREATE INDEX series_by_name ON series (name, id);
