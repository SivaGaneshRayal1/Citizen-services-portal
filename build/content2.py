# Extra content: tricky questions, cheat sheets, extra lessons/questions, two new modules.
from content import M, L, Q

def T(id, t, p, ans, sql=None):
    return dict(id=id, t=t, p=p, ans=ans, sql=sql)

def add(mi, k=(), rec=(), l=(), q=()):
    m = M[mi]
    m.setdefault('k', []).extend(k)
    m['rec'] = list(rec)
    m['l'].extend(l)
    m['q'].extend(q)

# 1 Database basics
add(0, rec=[
 'A DBMS is the software; a database is the organised data it manages.',
 'Relational = tables linked by keys, queried with SQL.',
 'DDL builds, DML changes, DQL reads, DCL permits, TCL commits or undoes.',
 'Use DECIMAL for money, never FLOAT.',
 'SQL for exact, related data; NoSQL for flexible shapes and huge scale.'],
k=[
 T('bk1','Is SQL case-sensitive?','Are keywords, table names and the text you compare case-sensitive?',
   'Keywords are not: select = SELECT. Text comparison depends on the database and its collation: MySQL compares case-insensitively by default, PostgreSQL is case-sensitive (\'Pune\' ≠ \'pune\'). In PostgreSQL, names in double quotes ("MyTable") become case-sensitive. Safe habit: write keywords in capitals and names in lowercase.'),
 T('bk2','Is an empty string the same as NULL?','Predict both values below (1 = true, 0 = false).',
   'No. An empty string is a known value that happens to be empty; NULL means unknown. The one famous exception is Oracle, which treats \'\' as NULL. Interviewers love this one.',
   "SELECT '' IS NULL   AS empty_is_null,\n       NULL IS NULL AS null_is_null;"),
 T('bk3','Database vs schema vs table','What is the difference?',
   'A database is the whole container. A schema is a named folder inside it that groups tables (sales.orders, hr.employees) and helps with permissions. A table holds the rows. In MySQL, "schema" and "database" mean the same thing.'),
 T('bk4','Can a table have no primary key?','Is it allowed, and is it a good idea?',
   'It is allowed, but almost always a bad idea: you cannot reliably update or delete one exact row, duplicates can creep in, replication tools and ORMs often need a key, and in MySQL InnoDB a hidden key is created anyway. Always give tables a primary key.')])

# 2 Your first queries
add(1, rec=[
 'Run order: FROM → WHERE → GROUP BY → HAVING → SELECT → ORDER BY → LIMIT.',
 'NULL is unknown: use IS NULL, never = NULL.',
 'COALESCE(x, default) replaces NULL; NULLIF(a, b) turns a value into NULL.',
 'LIKE: % = any characters, _ = exactly one character.',
 'LIMIT without ORDER BY gives rows in no guaranteed order.'],
l=[L('s9','NULLIF and safe division','Turn a value into NULL on purpose, often to avoid dividing by zero.',
 '<code>NULLIF(a, b)</code> returns NULL if a equals b, otherwise a. Its most common use: <code>total / NULLIF(count, 0)</code>. If count is 0, you divide by NULL and get NULL instead of a "division by zero" error. Pair it with COALESCE to show 0 instead.',
 a='A calculator that shows a blank instead of crashing when you divide by zero.',
 q="SELECT name, salary,\n  NULLIF(dept_id, 3)            AS not_hr_dept,\n  100 / NULLIF(dept_id - 1, 0)  AS safe_divide\nFROM employees\nLIMIT 4;",
 n='For Engineering (dept 1), dept_id − 1 is 0, so NULLIF turns it into NULL and the division safely gives NULL.')],
k=[
 T('sk1','NULL = NULL','What does this return?',
   'NULL = NULL is NULL (unknown), not true. Only IS NULL gives a real true/false answer. That is why WHERE x = NULL never matches anything.',
   'SELECT NULL = NULL  AS equals,\n       NULL IS NULL AS is_null;'),
 T('sk2','The missing customer','How many customers does this return? We have Neha (Pune), Arjun (Delhi), Sara (no city), Vikram (Pune).',
   'Only Arjun. Sara\'s city is NULL, and NULL <> \'Pune\' is unknown, not true, so she is dropped. To include her: WHERE city <> \'Pune\' OR city IS NULL. In PostgreSQL you can also write WHERE city IS DISTINCT FROM \'Pune\'.',
   "SELECT name FROM customers\nWHERE city <> 'Pune';"),
 T('sk3','NOT IN with a NULL','How many rows come back?',
   'Zero! NOT IN (1, NULL) means dept_id <> 1 AND dept_id <> NULL. The second part is always unknown, so no row can ever pass. Any NULL inside a NOT IN list wipes out the whole result.',
   'SELECT name FROM employees\nWHERE dept_id NOT IN (1, NULL);'),
 T('sk4','Where do NULLs go when sorting?','In which position will Sara (no city) appear?',
   'It depends on the database! SQLite and MySQL put NULLs first when sorting ascending; PostgreSQL and Oracle put them last. You can control it with ORDER BY city NULLS LAST (PostgreSQL, Oracle, SQLite) or ORDER BY city IS NULL, city (MySQL).',
   'SELECT name, city FROM customers\nORDER BY city;'),
 T('sk5','Alias in WHERE','Why does SELECT salary*12 AS yearly FROM employees WHERE yearly > 1000000 fail in most databases?',
   'WHERE runs before SELECT, so the alias "yearly" does not exist yet. Repeat the expression (WHERE salary*12 > 1000000) or wrap the query in a subquery or CTE. ORDER BY can use the alias because it runs after SELECT. (SQLite and MySQL\'s HAVING are lenient, but don\'t rely on it.)'),
 T('sk6','BETWEEN and timestamps','If created_at is a TIMESTAMP, does WHERE created_at BETWEEN \'2026-01-01\' AND \'2026-01-31\' include everything on January 31st?',
   'No. \'2026-01-31\' means midnight at the very start of the 31st, so an order at 2026-01-31 14:30 is left out. Safer: WHERE created_at >= \'2026-01-01\' AND created_at < \'2026-02-01\'.'),
 T('sk7','DISTINCT on two columns','Does SELECT DISTINCT dept_id, manager_id remove duplicate dept_ids?',
   'No. DISTINCT applies to the whole row, so it removes rows where the combination (dept_id, manager_id) repeats. The same dept_id can still appear several times with different managers.')])

# 3 Grouping
add(2, rec=[
 'COUNT(*) counts rows; COUNT(col) skips NULLs; COUNT(DISTINCT col) counts unique values.',
 'Every SELECT column must be grouped or aggregated.',
 'WHERE filters rows before grouping; HAVING filters groups after.',
 'SUM(CASE WHEN … THEN 1 ELSE 0 END) counts rows that match a condition.',
 'Aggregates on zero rows: COUNT gives 0, SUM/AVG/MAX give NULL.'],
k=[
 T('ak1','AVG ignores NULLs','What is the average of 10, NULL and 20?',
   '15, not 10. AVG skips the NULL and divides 30 by 2. If you want missing values to count as 0, use AVG(COALESCE(x, 0)).',
   'SELECT AVG(x) AS avg_x, SUM(x) AS sum_x, COUNT(x) AS count_x, COUNT(*) AS rows_\nFROM (SELECT 10 AS x UNION ALL SELECT NULL UNION ALL SELECT 20);'),
 T('ak2','SUM of nothing','No order is above 99,999. What do SUM and COUNT return?',
   'SUM returns NULL (not 0) and COUNT returns 0. Reports often show "blank" totals because of this. Use COALESCE(SUM(amount), 0).',
   'SELECT SUM(amount) AS total, COUNT(*) AS how_many\nFROM orders\nWHERE amount > 99999;'),
 T('ak3','COUNT(*) vs COUNT(1)','Which is faster?',
   'Neither. Both count every row and modern databases treat them exactly the same. COUNT(column) is the different one: it skips NULLs.'),
 T('ak4','HAVING without GROUP BY','Is this valid, and what does it return?',
   'Yes. Without GROUP BY, the whole table is one group, so HAVING filters that single group. 7 employees is more than 5, so you get one row: 7.',
   'SELECT COUNT(*) AS staff\nFROM employees\nHAVING COUNT(*) > 5;'),
 T('ak5','Column not in GROUP BY','SELECT dept_id, name, COUNT(*) FROM employees GROUP BY dept_id. What happens?',
   'PostgreSQL, SQL Server and Oracle give an error: name is neither grouped nor aggregated, so which name should they show? Old MySQL versions (and SQLite) silently pick any name from the group, which is a hidden bug. Fix: group by name too, or use MAX(name), or use a window function.'),
 T('ak6','GROUP BY and NULL','Do rows with a NULL dept_id disappear when you GROUP BY dept_id?',
   'No. All NULLs are put together into one group. Karan appears as a group with dept_id NULL.',
   'SELECT dept_id, COUNT(*) AS staff\nFROM employees\nGROUP BY dept_id;')])

# 4 Joins
add(3, rec=[
 'INNER = matches only; LEFT = all left rows + matches; FULL = everything; CROSS = every pair.',
 'Find missing matches: LEFT JOIN … WHERE right.id IS NULL (or NOT EXISTS).',
 'Right-table filters in a LEFT JOIN go in ON, not WHERE.',
 'Joining to "many" rows multiplies rows; aggregate first, then join.',
 'NULL never matches NULL in a join condition.'],
l=[
 L('j8','Semi-join: EXISTS instead of JOIN','Check that a match exists without repeating rows.',
  'If you JOIN customers to orders just to find "customers who ordered", a customer with 3 orders appears 3 times. A <b>semi-join</b> with <code>EXISTS</code> (or <code>IN</code>) returns each customer once, and the database can stop at the first match.',
  q="SELECT c.name\nFROM customers c\nWHERE EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id);",
  n='Neha has 3 orders but appears once. With a plain JOIN she would appear 3 times.'),
 L('j9','Non-equi joins (joining on a range)','Joins don\'t have to use = ; they can use BETWEEN, < or >.',
  'A <b>non-equi join</b> matches rows using a range. A classic example: put each employee into a salary grade stored in a separate table. Here the grades table is made on the fly with a CTE.',
  q="WITH grades(grade, low, high) AS (\n  VALUES ('C', 0, 59999), ('B', 60000, 89999), ('A', 90000, 999999)\n)\nSELECT e.name, e.salary, g.grade\nFROM employees e\nJOIN grades g ON e.salary BETWEEN g.low AND g.high\nORDER BY e.salary DESC;")],
k=[
 T('jk1','Count after a LEFT JOIN','Neha has 3 orders, Arjun 3, Sara 1, Vikram 0. How many rows?',
   '8. Each order makes one row (3 + 3 + 1 = 7) and Vikram, with no orders, still gets one row filled with NULLs. COUNT(o.id) instead of COUNT(*) would give 7.',
   'SELECT COUNT(*) AS rows_\nFROM customers c\nLEFT JOIN orders o ON o.customer_id = c.id;'),
 T('jk2','The doubled total','Order 105 is worth 450. Why does this query say 900?',
   'Order 105 has 2 items, so joining to order_items makes 2 rows, and SUM adds the order amount twice. This "fan-out" is one of the most common bugs in real reports. Fix: SUM the order amount before joining, or SUM(DISTINCT …) only if amounts can\'t repeat.',
   'SELECT o.id, SUM(o.amount) AS wrong_total\nFROM orders o\nJOIN order_items oi ON oi.order_id = o.id\nWHERE o.id = 105\nGROUP BY o.id;'),
 T('jk3','Pairs without repeats','Find pairs of employees with the same salary, each pair once.',
   'Use a self join with a.id < b.id. If you write a.id <> b.id you get each pair twice (Ravi–Priya and Priya–Ravi), and with no condition you also pair each person with themselves.',
   'SELECT a.name, b.name AS same_salary_as\nFROM employees a\nJOIN employees b ON a.salary = b.salary AND a.id < b.id;'),
 T('jk4','Joining on NULLs','Two tables both have rows with code = NULL. Does JOIN … ON a.code = b.code match them?',
   'No. NULL = NULL is unknown, so those rows never join. If you really want NULLs to match, use a.code IS NOT DISTINCT FROM b.code (PostgreSQL) or a.code <=> b.code (MySQL).'),
 T('jk5','Comma joins','Is SELECT * FROM a, b WHERE a.id = b.a_id the same as an INNER JOIN?',
   'Yes, it gives the same result; it is the old (SQL-89) syntax. But forget the WHERE and you silently get a CROSS JOIN of every pair. Explicit JOIN … ON is clearer and safer.'),
 T('jk6','ON vs WHERE in an INNER JOIN','Does it matter if a filter goes in ON or WHERE for an INNER JOIN?',
   'For INNER JOIN, no: the result is the same. It only matters for OUTER joins (LEFT, RIGHT, FULL), where a WHERE filter on the outer table removes the NULL rows.')])

# 5 Subqueries
add(4, rec=[
 'A scalar subquery must return one value.',
 'Prefer NOT EXISTS over NOT IN when NULLs are possible.',
 'Correlated subqueries run per outer row; joins or windows are often faster.',
 'CTEs (WITH) make queries readable steps; RECURSIVE walks hierarchies.'],
l=[L('c6','LATERAL joins (and CROSS APPLY)','A subquery that can use columns from the table before it.',
 'A normal subquery in FROM cannot see the other tables. <code>LATERAL</code> (PostgreSQL, MySQL 8) or <code>CROSS APPLY</code> (SQL Server) runs the subquery once per row and lets it use that row. Great for "top 3 orders for each customer".',
 pre='-- PostgreSQL: latest 2 orders per customer\nSELECT c.name, o.id, o.order_date\nFROM customers c\nCROSS JOIN LATERAL (\n  SELECT id, order_date FROM orders\n  WHERE customer_id = c.id\n  ORDER BY order_date DESC\n  LIMIT 2\n) o;')],
k=[
 T('ck1','The NOT IN disaster','"Who is not anyone\'s manager?" Asha manages people, but Ravi, Priya and others don\'t. How many rows?',
   'Zero! The subquery returns manager_id values including NULL (Asha has no manager). One NULL makes the whole NOT IN unknown for every row. Fix: NOT EXISTS, or add WHERE manager_id IS NOT NULL inside the subquery.',
   'SELECT name FROM employees\nWHERE id NOT IN (SELECT manager_id FROM employees);'),
 T('ck2','What EXISTS looks at','Does it matter what you write in SELECT inside EXISTS?',
   'No. EXISTS only checks whether any row comes back, so SELECT 1, SELECT * and even SELECT NULL all behave the same. Here every employee passes because the subquery always has rows.',
   'SELECT COUNT(*) AS passed\nFROM employees\nWHERE EXISTS (SELECT NULL);'),
 T('ck3','Scalar subquery with many rows','What happens with WHERE salary = (SELECT salary FROM employees WHERE dept_id = 1)?',
   'Department 1 has 3 people, so the subquery returns 3 values where one is expected. PostgreSQL, MySQL and SQL Server raise an error ("more than one row returned"). SQLite silently uses the first value, which hides the bug. Use IN, or an aggregate like MAX().'),
 T('ck4','Is a CTE run once?','If you use a CTE twice in a query, is it calculated once?',
   'It depends. PostgreSQL 12+ usually inlines a CTE like a view (you can force once with AS MATERIALIZED). SQL Server re-runs it each time it is referenced. A CTE is mainly for readability, not a guaranteed cache.'),
 T('ck5','Recursive CTE that never ends','How can a recursive CTE run forever, and how do you stop it?',
   'If the data has a cycle (A manages B, B manages A), the recursion keeps finding "new" rows. Guard it with a depth column (WHERE level < 20), use UNION instead of UNION ALL to drop repeats, or track visited ids (PostgreSQL 14 has CYCLE detection).')])

# 6 Set operations
add(5, rec=[
 'UNION removes duplicates; UNION ALL keeps them and is faster.',
 'Same number of columns with compatible types; names come from the first query.',
 'ORDER BY goes once, at the very end.',
 'Set operations treat two NULLs as equal.'],
k=[
 T('uk1','Whose column names?','What is the column called in the result?',
   'person. A UNION takes its column names from the first query.',
   "SELECT name AS person FROM employees WHERE id = 1\nUNION\nSELECT name FROM customers WHERE id = 1;"),
 T('uk2','Are two NULLs duplicates?','How many rows does this return?',
   'One. Even though NULL = NULL is unknown, set operations (UNION, INTERSECT, EXCEPT) and DISTINCT treat NULLs as duplicates of each other.',
   'SELECT NULL AS x\nUNION\nSELECT NULL;'),
 T('uk3','ORDER BY inside UNION','Can each part of a UNION have its own ORDER BY?',
   'No. One ORDER BY goes at the end and sorts the combined result. To sort or LIMIT one part separately, wrap it in brackets as a subquery.'),
 T('uk4','INTERSECT vs INNER JOIN','How is INTERSECT different from an INNER JOIN?',
   'INTERSECT compares whole rows, removes duplicates and treats NULLs as equal. A JOIN matches on the columns you choose, keeps duplicates (and can multiply them) and never matches NULLs.')])

# 7 Window functions
add(6, rec=[
 'Window = OVER(...): calculates across rows but keeps every row.',
 'ROW_NUMBER 1,2,3 · RANK 1,1,3 · DENSE_RANK 1,1,2.',
 'LAG/LEAD look at the previous/next row.',
 'SUM(...) OVER (ORDER BY ...) = running total.',
 'You can\'t filter a window function in WHERE; wrap it in a CTE.'],
k=[
 T('wk1','Why not WHERE ROW_NUMBER() = 1?','Why does WHERE ROW_NUMBER() OVER (...) = 1 give an error?',
   'Window functions are calculated after WHERE (in the SELECT step), so WHERE can\'t see them. Put the window function in a CTE or subquery and filter outside. Some databases (Snowflake, BigQuery, DuckDB) add a QUALIFY clause for this.'),
 T('wk2','LAST_VALUE surprise','Most people expect "Karan" (lowest salary) in every row. What do you actually get?',
   'With ORDER BY, the default frame is "from the first row up to the current row", so LAST_VALUE just returns the current row (or its last tie). Fix: add ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING.',
   'SELECT name, salary,\n  LAST_VALUE(name) OVER (ORDER BY salary DESC) AS last_value\nFROM employees;'),
 T('wk3','RANGE vs ROWS','Ravi and Priya both earn 85,000. Why do the two running totals differ on their rows?',
   'The default frame is RANGE, which treats tied rows (peers) as one block, so both get the total including both 85,000s. ROWS counts physical rows one at a time.',
   'SELECT name, salary,\n  SUM(salary) OVER (ORDER BY salary) AS range_total,\n  SUM(salary) OVER (ORDER BY salary ROWS UNBOUNDED PRECEDING) AS rows_total\nFROM employees;'),
 T('wk4','Percent of total in one query','Show each department\'s staff count and its share of all staff, without a subquery.',
   'You can put an aggregate inside a window: SUM(COUNT(*)) OVER () adds up the group counts across all groups.',
   'SELECT dept_id, COUNT(*) AS staff,\n  ROUND(100.0 * COUNT(*) / SUM(COUNT(*)) OVER (), 1) AS pct\nFROM employees\nGROUP BY dept_id;'),
 T('wk5','ROW_NUMBER with ties is random','Is ROW_NUMBER() OVER (ORDER BY salary DESC) always the same for Ravi and Priya?',
   'No. They tie, so the database may number them 3,4 or 4,3, and it can change between runs. Add a tie-breaker: ORDER BY salary DESC, id.')])

# 8 Text and dates
add(7, rec=[
 'Integer ÷ integer = integer in many databases: multiply by 1.0.',
 'Anything || NULL = NULL; MySQL CONCAT_WS skips NULLs.',
 'Store dates as DATE/TIMESTAMP, not text, and timestamps in UTC.',
 'Use half-open ranges for dates: >= start AND < next_start.'],
k=[
 T('tk1','Joining text with NULL','What is the result?',
   'NULL. Joining anything with NULL gives NULL (MySQL\'s CONCAT does the same). Wrap columns in COALESCE(col, \'\') or use CONCAT_WS in MySQL, which skips NULLs.',
   "SELECT 'Hello ' || NULL AS greeting;"),
 T('tk2','Dates stored as text','Is \'2026-1-5\' (5 January) earlier than \'2026-01-10\'? What does the database say?',
   'It says false (0), because text is compared character by character and \'1\' > \'0\' at position 6. Dates stored as text sort wrongly unless they are always zero-padded YYYY-MM-DD. Use a real DATE type.',
   "SELECT '2026-1-5' < '2026-01-10' AS is_earlier;"),
 T('tk3','The percentage that is always 0','Why does SELECT cancelled_count / total_count * 100 often return 0?',
   'Both counts are integers, so 2 / 7 is 0 before it is multiplied by 100. Multiply first by 100.0 (a decimal): 100.0 * cancelled_count / total_count.',
   "SELECT 2 / 7 * 100    AS wrong,\n       100.0 * 2 / 7 AS right_;"),
 T('tk4','LENGTH of "café"','Does LENGTH(\'café\') return 4?',
   'In MySQL, LENGTH counts bytes, so it returns 5 (é takes 2 bytes in UTF-8); CHAR_LENGTH returns 4. PostgreSQL and SQLite LENGTH count characters (4).'),
 T('tk5','Time zones','A user in India places an order at 11:30 pm on 31 March. In which month does it appear in a report run in UTC?',
   'March 31, 11:30 pm IST is 6:00 pm UTC on March 31, so March. But an order at 1:00 am IST on 1 April is 7:30 pm UTC on 31 March, so a UTC report counts it in March! Store timestamps in UTC (TIMESTAMPTZ in PostgreSQL) and convert to the user\'s time zone when reporting.')])

# 9 Creating and changing data
add(8, rec=[
 'Always write the WHERE before running UPDATE or DELETE.',
 'DELETE = some rows; TRUNCATE = all rows; DROP = the table.',
 'Constraints keep bad data out: PK, FK, UNIQUE, NOT NULL, CHECK, DEFAULT.',
 'Upsert: ON CONFLICT … DO UPDATE (PostgreSQL) / ON DUPLICATE KEY UPDATE (MySQL).',
 'A foreign key column may be NULL unless you add NOT NULL.'],
k=[
 T('dk1','UNIQUE with many NULLs','Our email column is UNIQUE and Sneha already has no email. Can two more people have NULL emails?',
   'In PostgreSQL, MySQL, SQLite and Oracle: yes, because NULLs are not equal to each other, so they are not duplicates. SQL Server allows only one NULL in a UNIQUE column (unless you use a filtered index). PostgreSQL 15 adds UNIQUE NULLS NOT DISTINCT to forbid it.',
   "INSERT INTO employees (id, name, salary) VALUES (8, 'Tara', 50000), (9, 'Dev', 52000);\nSELECT COUNT(*) AS without_email FROM employees WHERE email IS NULL;"),
 T('dk2','Does DELETE reset the counter?','After DELETE FROM orders, what id does the next auto-increment row get?',
   'DELETE does not reset auto-increment: the next id continues where it left off. TRUNCATE usually resets it (MySQL, SQL Server; PostgreSQL with RESTART IDENTITY).'),
 T('dk3','Swapping two columns','What does UPDATE t SET a = b, b = a do?',
   'In standard SQL (PostgreSQL, SQL Server, Oracle, SQLite) the right-hand side uses the old values, so a and b swap. In MySQL, assignments run left to right, so both columns end up equal to the old b. A real cross-database gotcha.'),
 T('dk4','Can DDL be rolled back?','Inside a transaction, can you ROLLBACK a CREATE TABLE or TRUNCATE?',
   'In PostgreSQL and SQL Server, yes: DDL is transactional. In MySQL and Oracle, DDL statements commit automatically, so they can\'t be rolled back.'),
 T('dk5','Foreign key with NULL','Karan has dept_id NULL, but dept_id is a foreign key. Why is that allowed?',
   'A foreign key only checks values that are not NULL. NULL means "no department yet". If every employee must have a department, add NOT NULL to the column.')])

# 10 Design
add(9, rec=[
 'Primary key: unique and never NULL. Foreign key: points to another table\'s key.',
 'The foreign key goes on the "many" side; many-to-many needs a junction table.',
 '1NF one value per cell · 2NF whole key · 3NF nothing but the key.',
 'Normalise for correctness; denormalise only where reads are proven slow.',
 'Don\'t store values you can calculate (store birth date, not age).'],
k=[
 T('nk1','Age or birth date?','Should a users table store age or date_of_birth?',
   'Date of birth. Age changes every year, so a stored age becomes wrong. Calculate age when you need it. The same goes for any derived value, unless you have a good performance reason.'),
 T('nk2','A list in one column','Why is a column like tags = \'sql,python,java\' a bad idea?',
   'It breaks 1NF. You can\'t index or join on one tag, searching needs slow LIKE \'%python%\' (which also matches "micropython"), and you can\'t enforce valid tags. Use a separate table: item_tags(item_id, tag_id).'),
 T('nk3','EAV tables','What is the Entity-Attribute-Value pattern and why do people warn against it?',
   'A table like (entity_id, attribute, value) lets you store any field without changing the schema. But you lose data types and constraints, queries need many self-joins, and it is slow. Prefer real columns, or a JSON column for truly flexible extras.'),
 T('nk4','Is 3NF always best?','Would you ever design below 3NF on purpose?',
   'Yes. Data warehouses use star schemas that are denormalised for fast analytics, and busy apps store totals or counts to avoid heavy joins. Interviewers want to hear that you know the trade-off: faster reads vs harder updates and risk of inconsistency.'),
 T('nk5','Natural or surrogate key?','Should a users table use email as its primary key?',
   'Usually no. Emails change, and when they do, every foreign key that points to them must change too. Use a surrogate id (number or UUID) as the primary key and put a UNIQUE constraint on email.')])

# 11 Indexes
add(10, rec=[
 'An index is a sorted lookup (usually a B-tree) that avoids full scans.',
 'Composite index (a, b): helps a, or a + b, but not b alone.',
 'Functions on indexed columns and leading % in LIKE stop index use.',
 'Indexes speed reads but slow writes and use space.',
 'Read EXPLAIN: Seq Scan / SCAN = reading everything.'],
k=[
 T('ik1','Why is my index ignored?','You added an index but EXPLAIN still shows a full scan. Give 5 possible reasons.',
   '1) The table is small, so a scan is cheaper. 2) The query returns a large share of rows (low selectivity), so reading everything is faster. 3) The column is wrapped in a function or maths. 4) A type mismatch forces a conversion, e.g. comparing a VARCHAR phone column to a number. 5) Statistics are out of date. Also: OR across different columns, or a composite index used without its first column.'),
 T('ik2','Two indexes or one composite?','Is an index on (city, signup_date) the same as one index on city plus one on signup_date?',
   'No. The composite index can handle WHERE city = \'Pune\' AND signup_date > … in one lookup and can also give rows already sorted by signup_date within a city. Two single indexes may be combined (bitmap AND in PostgreSQL) but that is usually slower.'),
 T('ik3','LIKE and indexes','Which of these can use an index on name? LIKE \'Pri%\', LIKE \'%ya\', LIKE \'%iy%\'',
   'Only LIKE \'Pri%\', because the start of the text is known, like looking up a word in a dictionary. For "contains" searches use a full-text index or trigram index (pg_trgm in PostgreSQL).'),
 T('ik4','Is COUNT(*) instant?','Why can SELECT COUNT(*) FROM big_table be slow in PostgreSQL and MySQL InnoDB?',
   'Because of MVCC, different transactions may see different numbers of rows, so the database must actually check rows (or a full index). For an estimate, read table statistics instead (pg_class.reltuples, or information_schema in MySQL).'),
 T('ik5','Index on a yes/no column','Does an index on is_active (true/false) help?',
   'Usually not, because each value matches about half the table. Exception: if only 1% of rows are active, a partial index (WHERE is_active) is great. Selectivity is what matters.')])

# 12 Transactions
add(11, rec=[
 'Transaction = all or nothing: BEGIN … COMMIT / ROLLBACK.',
 'ACID: Atomicity, Consistency, Isolation, Durability.',
 'Problems: dirty read, non-repeatable read, phantom read, lost update.',
 'Levels: Read Uncommitted < Read Committed < Repeatable Read < Serializable.',
 'Deadlocks: lock in the same order, keep transactions short, retry.'],
l=[L('x9','Savepoints','Undo part of a transaction without undoing all of it.',
 'A <b>savepoint</b> is a bookmark inside a transaction. <code>ROLLBACK TO savepoint</code> undoes everything after it but keeps the work before it, and the transaction stays open. Below: we delete order 101, set a savepoint, delete everything, then roll back to the savepoint. Only order 101 stays deleted.',
 a='Saving your game before a boss fight. If it goes badly, you reload the save, not the whole game.',
 q='BEGIN;\nDELETE FROM orders WHERE id = 101;\nSAVEPOINT before_mistake;\nDELETE FROM orders;\nROLLBACK TO before_mistake;\nCOMMIT;\n\nSELECT COUNT(*) AS orders_left FROM orders;')],
k=[
 T('xk1','Is a single SELECT in a transaction?','If you never write BEGIN, are your queries in a transaction?',
   'Yes. In autocommit mode (the default), every single statement is its own transaction that commits automatically. BEGIN just lets you group several statements into one.'),
 T('xk2','The lost update','Two people run "read stock (10), subtract 1, write 9" at the same time. What is the final stock, and how do you fix it?',
   'It ends at 9 instead of 8, because both read 10. Fixes: do it in one statement (UPDATE products SET stock = stock - 1 WHERE id = 7), lock the row with SELECT … FOR UPDATE, use optimistic locking with a version column, or use Serializable isolation.'),
 T('xk3','Deadlock on one row?','Can two transactions deadlock while touching just one row?',
   'Yes. Both take a shared (read) lock on the row, then both try to upgrade to an exclusive (write) lock. Each waits for the other to release its shared lock. Using SELECT … FOR UPDATE from the start avoids this.'),
 T('xk4','Serializable and errors','At Serializable isolation, why might a perfectly good transaction fail?',
   'PostgreSQL (and others) detect when concurrent transactions could produce a result that no one-at-a-time order would give, and abort one with a "could not serialize access" error. The app must catch it and retry. Safety costs retries.'),
 T('xk5','Crash halfway','The server loses power after COMMIT but before the data pages are written to disk. Is the data lost?',
   'No. Before COMMIT returns, the change is written to the write-ahead log (WAL / redo log) on disk. On restart, the database replays the log. Uncommitted changes are rolled back. That is how Durability works.'),
 T('xk6','ACID C vs CAP C','Is the "C" in ACID the same as the "C" in CAP?',
   'No! ACID consistency means the data always follows your rules and constraints. CAP consistency means every node in a distributed system returns the latest write. Same letter, different ideas; a favourite trick question.')])

# 13 Views
add(12, rec=[
 'View = saved query, no data stored, always current.',
 'Materialized view = stored result, fast but needs REFRESH.',
 'Function returns a value and works in SELECT; procedure is CALLed and can manage transactions.',
 'Triggers run automatically on INSERT/UPDATE/DELETE; OLD and NEW hold the row.'],
k=[
 T('vk1','Can you UPDATE a view?','Can you run UPDATE or INSERT against a view?',
   'Simple views (one table, no GROUP BY, DISTINCT or aggregates) are updatable in most databases, and the change goes to the base table. Complex views are not, unless you add INSTEAD OF triggers. WITH CHECK OPTION stops updates that would make a row disappear from the view.'),
 T('vk2','Does a view make queries faster?','Will wrapping a slow query in a view speed it up?',
   'No. A normal view runs its query every time; it\'s about convenience and security. To speed things up, use a materialized view, a summary table or better indexes.'),
 T('vk3','Changing the table under a view','What happens to a view if you drop a column it uses?',
   'PostgreSQL refuses to drop the column while a view depends on it (unless you use CASCADE, which drops the view too). In some other databases the view silently becomes invalid and fails the next time it is used.'),
 T('vk4','Trigger loops','A trigger on table A updates table B, and a trigger on B updates A. What happens?',
   'They can call each other in a loop until the database hits its recursion limit and errors. Keep triggers simple, avoid chains, and check the nesting level if you must.')])

# 14 Scaling
add(13, rec=[
 'Scale up = bigger server; scale out = more servers.',
 'Replication copies data (helps reads, failover); sharding splits data (helps size and writes).',
 'Replicas lag: read your own writes from the primary.',
 'CAP: during a network split, choose consistency or availability.',
 'Fix queries and add caching before sharding.'],
k=[
 T('gk1','Read your own write','A user updates their profile and refreshes, but sees the old name. Why, and how do you fix it?',
   'The write went to the primary, but the read went to a replica that hadn\'t caught up yet (replication lag). Fixes: read from the primary for a short time after a user writes, route that user\'s session to the primary, or wait until the replica has reached the write\'s position.'),
 T('gk2','Why not shard on day one?','Sharding scales so well. Why not do it from the start?',
   'It adds a lot of complexity: joins and transactions across shards are hard, re-sharding is painful, and a bad shard key creates hot spots. A single well-tuned database with replicas handles far more than most apps need. Shard only when you have to.'),
 T('gk3','Is NoSQL faster?','"NoSQL is faster than SQL." True?',
   'Not in general. NoSQL stores are fast for the access patterns they were designed for (a key lookup in Redis, writes in Cassandra), often because they give up joins or strict consistency. For complex queries over related data, a relational database with good indexes is usually faster and simpler.'),
 T('gk4','Joins across shards','Orders and customers live on different shards. How do you run a report that joins them?',
   'Avoid it in the hot path: shard related tables by the same key (customer_id) so they live together, copy small reference tables to every shard, or send heavy cross-shard reports to a separate analytics store (data warehouse).')])

# 15 Patterns
add(14, rec=[
 'Top N per group: DENSE_RANK/ROW_NUMBER in a CTE, then WHERE rk <= N.',
 'Nth highest: DISTINCT + ORDER BY + LIMIT 1 OFFSET N-1, or DENSE_RANK = N.',
 'Streaks: date − ROW_NUMBER() gives a constant per streak.',
 'Pivot: SUM(CASE WHEN … THEN value END) per column.',
 'Always ask about ties, NULLs and empty results.'],
l=[L('p8','Median and percentiles','The middle value when the rows are sorted.',
 'PostgreSQL and Oracle have <code>PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY salary)</code>. Without it, number the rows and take the middle one (or the average of the middle two). With 7 salaries, the median is the 4th.',
 q='WITH s AS (\n  SELECT salary,\n    ROW_NUMBER() OVER (ORDER BY salary) AS rn,\n    COUNT(*) OVER () AS n\n  FROM employees\n)\nSELECT AVG(salary) AS median\nFROM s\nWHERE rn IN ((n + 1) / 2, (n + 2) / 2);', n='Sorted salaries: 45k, 60k, 70k, <b>85k</b>, 85k, 95k, 120k. The 4th one is 85,000.')],
q=[Q('pq11','M','Median salary','Find the median salary without using a median function.',
 'WITH s AS (\n  SELECT salary,\n    ROW_NUMBER() OVER (ORDER BY salary) AS rn,\n    COUNT(*) OVER () AS n\n  FROM employees\n)\nSELECT AVG(salary) AS median\nFROM s\nWHERE rn IN ((n + 1) / 2, (n + 2) / 2);', hint='Number the sorted rows, then pick the middle one or two.'),
 Q('pq12','H','Running total per customer','For each order, show the customer\'s running total of amount, in date order, restarting for each customer.',
 'SELECT customer_id, order_date, amount,\n  SUM(amount) OVER (PARTITION BY customer_id ORDER BY order_date) AS running_total\nFROM orders;', hint='PARTITION BY customer_id inside OVER.')],
k=[
 T('pk1','Second highest when everyone ties','If every employee earns 50,000, what should "second highest salary" return?',
   'NULL, because there is only one distinct salary. That is why the LeetCode answer wraps the query in SELECT (…) AS SecondHighestSalary: an empty result becomes NULL. Using MAX(salary) WHERE salary < MAX(salary) also returns NULL correctly.'),
 T('pk2','Top 3 with ties','"Top 3 earners": which ranking function should you use?',
   'Ask! ROW_NUMBER gives exactly 3 people even if there is a tie at 3rd place (someone is randomly left out). RANK can give more than 3 and skips numbers. DENSE_RANK gives the people with the top 3 distinct salaries. Saying this out loud scores points.'),
 T('pk3','Deleting duplicates safely','Why can\'t you just write DELETE FROM people WHERE email IN (SELECT email … HAVING COUNT(*) > 1)?',
   'That deletes every copy, including the one you wanted to keep. Number the rows per email with ROW_NUMBER() and delete only rows with rn > 1, or delete where a twin with a smaller id exists.'),
 T('pk4','Missing days in a report','A daily sales report skips days with no sales. How do you show those days with 0?',
   'Generate a calendar of all dates (generate_series in PostgreSQL, a recursive CTE elsewhere, or a calendar table), LEFT JOIN sales onto it, and COALESCE(SUM(amount), 0).',
   "WITH RECURSIVE days(d) AS (\n  SELECT '2026-03-01'\n  UNION ALL SELECT DATE(d, '+1 day') FROM days WHERE d < '2026-03-10'\n)\nSELECT d AS day, COALESCE(SUM(o.amount), 0) AS sales\nFROM days\nLEFT JOIN orders o ON o.order_date = d\nGROUP BY d;")])

# 16 NEW: Security and administration
M.append(dict(t='Security and administration', d='SQL injection, permissions, backups and keeping data safe',
why='Backend and DBA interviews always include "what is SQL injection?" and "how would you back up a database?".',
rec=['Never build SQL by gluing user input into strings: use parameters.',
 'You can\'t parameterise table or column names: whitelist them.',
 'Least privilege: each app gets only the permissions it needs.',
 'Backups are only real if you have tested restoring them.',
 'Hash passwords (bcrypt/argon2); encrypt in transit (TLS) and at rest.'],
l=[
 L('sec1','SQL injection','An attacker sneaks their own SQL into your query through an input box.',
  'If code builds a query by gluing in user input, like <code>"... WHERE name = \'" + input + "\'"</code>, a user can type <code>\' OR \'1\'=\'1</code>. The query becomes <code>WHERE name = \'\' OR \'1\'=\'1\'</code>, which is always true, so every row leaks. Worse inputs can delete tables. It is one of the most common security holes on the web.',
  a='A form that says "write your name", and someone writes "my name, and also open the safe". If the clerk reads it out loud word for word, the safe opens.',
  q="-- What the app built after the user typed:  ' OR '1'='1\nSELECT * FROM customers\nWHERE name = '' OR '1'='1';", n='The attacker typed something that is not a name, and got every customer back.'),
 L('sec2','Prepared statements (the fix)','Send the query and the values separately, so values can never become code.',
  'With a <b>prepared statement</b> (parameterised query), the database receives the query shape with placeholders first, then the values. Whatever the user types is treated only as data. Every language supports it. ORMs do it for you, unless you use their "raw SQL" features carelessly.',
  pre="# Python (vulnerable)\ncur.execute(\"SELECT * FROM users WHERE email = '\" + email + \"'\")\n\n# Python (safe)\ncur.execute(\"SELECT * FROM users WHERE email = %s\", (email,))\n\n// Java (safe)\nPreparedStatement ps = conn.prepareStatement(\"SELECT * FROM users WHERE email = ?\");\nps.setString(1, email);",
  tip='Escaping quotes by hand is not enough; always use parameters.'),
 L('sec3','Users, roles and permissions','Control who can read or change what.',
  '<code>GRANT</code> gives permissions and <code>REVOKE</code> takes them away. Group permissions into <b>roles</b> (reporting, app_writer) and give roles to users. Follow <b>least privilege</b>: the web app shouldn\'t be able to DROP tables, and analysts usually only need SELECT.',
  pre='CREATE ROLE reporting;\nGRANT SELECT ON orders, customers TO reporting;\nGRANT reporting TO priya;\n\nREVOKE DELETE ON orders FROM app_user;'),
 L('sec4','Backups and recovery','Copies of your data, and a tested way to bring them back.',
  'A <b>full backup</b> copies everything; an <b>incremental</b> backup copies only what changed since the last one. <b>Point-in-time recovery</b> (PITR) restores a full backup and then replays the transaction log up to a chosen moment, like 10:41, just before someone ran a bad DELETE.',
  a='Photos on your phone: a full backup copies all of them; an incremental one only copies today\'s new photos.',
  tbl=(['Term','Meaning'],[['RPO (Recovery Point Objective)','How much data you can afford to lose, e.g. 5 minutes'],['RTO (Recovery Time Objective)','How long you can afford to be down, e.g. 1 hour'],['Logical backup','SQL statements, e.g. pg_dump, mysqldump. Portable, slower'],['Physical backup','Copies of the data files. Fast, same version only'],['PITR','Base backup + replay of the WAL/binlog to an exact time']]),
  tip='Say this in interviews: "A backup you have never restored is not a backup." Test restores regularly.'),
 L('sec5','Protecting sensitive data','Passwords, personal details and card numbers need extra care.',
  'Never store passwords, even encrypted: store a slow, salted <b>hash</b> (bcrypt, argon2). Use <b>TLS</b> for connections (encryption in transit) and disk or column encryption (at rest). <b>Mask</b> data for people who don\'t need it (show only the last 4 digits of a phone number), and keep audit logs of who read sensitive tables.'),
 L('sec6','Monitoring the database','Watch it before users complain.',
  'Turn on the <b>slow query log</b> (MySQL) or <b>pg_stat_statements</b> (PostgreSQL) to find the slowest and most frequent queries. Watch CPU, connections, replication lag, disk space and lock waits. Alert before disks fill up, which is a classic cause of outages.')],
q=[
 Q('secq1','C','Explain SQL injection','Explain it and how to prevent it, as you would to a junior developer.',
  'SQL injection happens when user input is pasted directly into a SQL string, so specially crafted input changes the meaning of the query, for example \' OR \'1\'=\'1 to return all rows or ; DROP TABLE users to destroy data. Prevent it with parameterised queries (prepared statements) everywhere, use an ORM safely, whitelist any dynamic table or column names, give the app account least privilege, and validate input.'),
 Q('secq2','C','Backup strategy','Design a backup plan for an e-commerce database that can lose at most 5 minutes of data.',
  'RPO 5 minutes rules out nightly backups alone. Take a full physical backup daily, continuously archive the WAL/binlog to separate storage (so you can do point-in-time recovery), keep a streaming replica for fast failover, store backups in another region, encrypt them, and test a full restore every month. Also define the RTO and practise the runbook.'),
 Q('secq3','C','Least privilege','What permissions should a typical web application\'s database user have?',
  'Only what it needs: SELECT, INSERT, UPDATE and maybe DELETE on its own tables. No DROP, ALTER, CREATE or GRANT, no access to other schemas, and no superuser. Migrations run with a separate, more powerful account. Analysts get a read-only account, ideally on a replica.'),
 Q('secq4','E','Spot the leak','Run the injected query from the lesson in the playground, then write the query the app should have sent for a customer named Neha.',
  "SELECT * FROM customers\nWHERE name = 'Neha';", hint='With parameters, the input is only ever a value.')],
k=[
 T('seck1','Parameterising a table name','Can you write SELECT * FROM ? and pass the table name as a parameter?',
  'No. Parameters can only stand for values, never for table names, column names or keywords like ASC/DESC. If those must be dynamic (for example a "sort by" dropdown), check the input against a fixed whitelist of allowed names in your code.'),
 T('seck2','Stored procedures and injection','"We use stored procedures, so we are safe from SQL injection." True?',
  'Not always. If the procedure builds SQL by concatenating its inputs and runs it with EXEC or EXECUTE, it is just as vulnerable. Procedures are safe only when they use their parameters directly or use parameterised dynamic SQL.'),
 T('seck3','Encrypting passwords','Is it fine to encrypt passwords with AES before storing them?',
  'No. Encryption can be reversed by anyone who gets the key. Passwords should be hashed with a slow, salted algorithm (bcrypt, scrypt, argon2), so even you can\'t recover them; you only check whether a login attempt produces the same hash.'),
 T('seck4','Is a replica a backup?','We have a live replica. Do we still need backups?',
  'Yes! A replica copies every change instantly, including a mistaken DELETE or a ransomware attack. Backups (and point-in-time recovery) let you go back to before the mistake. Replicas are for availability, backups are for recovery.')]))

# 17 NEW: Advanced SQL and how databases work
M.append(dict(t='Advanced SQL and internals', d='ROLLUP, JSON, MERGE, how queries run, storage and SQL dialects',
why='Senior and data-engineering rounds go one level deeper: how the database actually works and what differs between MySQL, PostgreSQL and SQL Server.',
rec=['ROLLUP/CUBE/GROUPING SETS add subtotal and grand-total rows.',
 'Query path: parse → optimise (pick a plan) → execute.',
 'Joins: nested loop (small/indexed), hash (big, no index), merge (sorted inputs).',
 'OLTP = many small fast transactions (row store); OLAP = big scans and aggregates (column store).',
 'WAL: changes hit the log before the data files, which gives durability and crash recovery.'],
l=[
 L('adv1','ROLLUP, CUBE and GROUPING SETS','Get subtotals and grand totals in the same result.',
  '<code>GROUP BY ROLLUP (dept_id)</code> adds one extra row with the grand total (shown with NULL as the group). <code>CUBE (a, b)</code> gives subtotals for every combination, and <code>GROUPING SETS</code> lets you list exactly which groupings you want. MySQL writes <code>GROUP BY dept_id WITH ROLLUP</code>. SQLite lacks ROLLUP, so the example builds the same result with UNION ALL.',
  pre='-- PostgreSQL / SQL Server / Oracle\nSELECT dept_id, SUM(salary) FROM employees GROUP BY ROLLUP (dept_id);\n-- MySQL\nSELECT dept_id, SUM(salary) FROM employees GROUP BY dept_id WITH ROLLUP;',
  q="SELECT CAST(dept_id AS TEXT) AS dept, SUM(salary) AS total_pay\nFROM employees GROUP BY dept_id\nUNION ALL\nSELECT 'ALL', SUM(salary) FROM employees;"),
 L('adv2','String aggregation','Join many rows of text into one value.',
  'Turn rows into a comma-separated list: <code>STRING_AGG(name, \', \')</code> in PostgreSQL and SQL Server, <code>GROUP_CONCAT(name SEPARATOR \', \')</code> in MySQL, <code>LISTAGG</code> in Oracle. SQLite uses GROUP_CONCAT.',
  q="SELECT dept_id, GROUP_CONCAT(name, ', ') AS team\nFROM employees\nGROUP BY dept_id;"),
 L('adv3','JSON inside SQL','Store and query flexible JSON data in a column.',
  'Modern databases store JSON and let you query inside it. PostgreSQL: <code>data-&gt;&gt;\'name\'</code> and the fast <b>JSONB</b> type with GIN indexes. MySQL: <code>JSON_EXTRACT(data, \'$.name\')</code> or <code>data-&gt;&gt;\'$.name\'</code>. Useful for flexible extras, but keep core fields as real columns.',
  q="SELECT json_extract('{\"name\":\"Asha\",\"skills\":[\"SQL\",\"Python\"]}', '$.name')      AS name,\n       json_extract('{\"name\":\"Asha\",\"skills\":[\"SQL\",\"Python\"]}', '$.skills[1]') AS second_skill;"),
 L('adv4','MERGE','Insert, update or delete in one statement by comparing two tables.',
  '<code>MERGE</code> (SQL Server, Oracle, PostgreSQL 15+) compares a source with a target: update rows that match, insert rows that don\'t, and optionally delete. It is the standard way to load daily data into a warehouse.',
  pre='MERGE INTO products t\nUSING new_prices s ON t.id = s.id\nWHEN MATCHED THEN UPDATE SET price = s.price\nWHEN NOT MATCHED THEN INSERT (id, name, price) VALUES (s.id, s.name, s.price);'),
 L('adv5','How a query is run','Parse, optimise, execute.',
  'The database <b>parses</b> your SQL and checks names, the <b>optimizer</b> estimates the cost of many possible plans using table statistics and picks the cheapest, and the <b>executor</b> runs that plan. Bad statistics lead to bad plans, which is why ANALYZE matters. The optimizer chooses between three join methods:',
  tbl=(['Join method','How it works','Best when'],[['Nested loop','For each row on one side, look up matches on the other','One side is small, and the other has an index'],['Hash join','Build a hash table from the smaller side, then probe it','Big tables, equality joins, no useful index'],['Merge join','Walk two sorted inputs side by side','Both inputs are already sorted, e.g. by an index']])),
 L('adv6','How data is stored','Pages, B+ trees, and row vs column storage.',
  'Data lives in fixed-size <b>pages</b> (8 KB in PostgreSQL, 16 KB in InnoDB); the database reads whole pages, never single rows. Indexes are <b>B+ trees</b>: shallow, sorted trees where 3 or 4 page reads find any row among millions. Write-heavy NoSQL stores (Cassandra, RocksDB) use <b>LSM trees</b> instead, which make writes very fast.',
  tbl=(['','Row store','Column store'],[['Stores','Whole rows together','Each column together'],['Great for','Fetching or changing whole rows (apps)','Scanning a few columns over millions of rows (reports)'],['Examples','PostgreSQL, MySQL, SQL Server','Snowflake, BigQuery, Redshift, ClickHouse']])),
 L('adv7','OLTP vs OLAP','Day-to-day apps vs analytics.',
  '<b>OLTP</b> (Online Transaction Processing) handles many small, fast reads and writes, like placing an order. <b>OLAP</b> (Online Analytical Processing) runs big queries over history, like "revenue by region for 3 years". Companies copy data from OLTP databases into a data warehouse with <b>ETL/ELT</b> pipelines so reports don\'t slow down the app.',
  tbl=(['','OLTP','OLAP'],[['Queries','Short, touch few rows','Long, scan millions of rows'],['Design','Normalised (3NF)','Denormalised (star schema)'],['Storage','Row store','Column store'],['Example','Swiggy placing an order','Swiggy\'s yearly sales dashboard']])),
 L('adv8','SQL dialect cheat sheet','The same idea, written differently in each database.',
  'Interviewers may ask which database you know. Knowing the main differences shows real experience.',
  tbl=(['Task','MySQL','PostgreSQL','SQL Server','Oracle'],[
   ['First 5 rows','LIMIT 5','LIMIT 5','TOP 5','FETCH FIRST 5 ROWS ONLY'],
   ['Auto id','AUTO_INCREMENT','GENERATED … AS IDENTITY / SERIAL','IDENTITY(1,1)','GENERATED AS IDENTITY'],
   ['Join text','CONCAT(a, b)','a || b','a + b or CONCAT','a || b'],
   ['If NULL','IFNULL / COALESCE','COALESCE','ISNULL / COALESCE','NVL / COALESCE'],
   ['Today','CURDATE()','CURRENT_DATE','CAST(GETDATE() AS DATE)','TRUNC(SYSDATE)'],
   ['Upsert','ON DUPLICATE KEY UPDATE','ON CONFLICT DO UPDATE','MERGE','MERGE'],
   ['List to text','GROUP_CONCAT','STRING_AGG','STRING_AGG','LISTAGG'],
   ['Default isolation','Repeatable Read','Read Committed','Read Committed','Read Committed']]))],
q=[
 Q('advq1','E','Team lists','Show each department name with a comma-separated list of its employees (departments with nobody can be left out).',
  "SELECT d.name, GROUP_CONCAT(e.name, ', ') AS team\nFROM departments d\nJOIN employees e ON e.dept_id = d.id\nGROUP BY d.name;", hint='GROUP_CONCAT in this playground (STRING_AGG in PostgreSQL).'),
 Q('advq2','M','Subtotals by hand','Show total salary per department plus a final "ALL" row with the grand total.',
  "SELECT CAST(dept_id AS TEXT) AS dept, SUM(salary) AS total\nFROM employees GROUP BY dept_id\nUNION ALL\nSELECT 'ALL', SUM(salary) FROM employees;", hint='UNION ALL a grand-total query (this is what ROLLUP does for you).'),
 Q('advq3','C','OLTP vs OLAP','Explain the difference and why companies keep them separate.',
  'OLTP systems run the live app with many small, fast transactions on normalised row-store tables. OLAP systems answer big analytical questions over lots of history, usually with denormalised star schemas on column stores. They are kept separate so heavy reports never slow down customers, and each can be tuned for its own job; ETL/ELT pipelines move data between them.'),
 Q('advq4','C','Choosing a join method','When would a database pick a hash join over a nested loop join?',
  'A hash join is chosen for large equality joins where neither side has a useful index: it builds a hash table from the smaller input and probes it with the larger, which is roughly linear. A nested loop is better when the outer side is small and the inner side has an index to look up each row quickly.')],
k=[
 T('advk1','ROLLUP NULL or real NULL?','In a ROLLUP result, how do you tell the grand-total row (NULL) apart from a real group whose value is NULL?',
  'Use the GROUPING() function: GROUPING(dept_id) returns 1 on subtotal/total rows created by ROLLUP and 0 on normal rows. Then label them, e.g. CASE WHEN GROUPING(dept_id) = 1 THEN \'All\' ELSE … END.'),
 T('advk2','Why VACUUM?','What is VACUUM in PostgreSQL and why is it needed?',
  'Because of MVCC, UPDATE and DELETE leave old row versions ("dead tuples") behind. VACUUM cleans them up so the space can be reused and keeps statistics and the visibility map current. Autovacuum does it in the background; if it falls behind, tables bloat and queries slow down.'),
 T('advk3','JSON or columns?','Your team wants to store all user fields in one JSON column "for flexibility". What do you say?',
  'Keep fields you filter, join or validate on as real columns: they get types, constraints, foreign keys and simple indexes. Use JSON only for truly variable extras (like settings). If you must query inside JSON in PostgreSQL, use JSONB with a GIN or expression index.')]))
