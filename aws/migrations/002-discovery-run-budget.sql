-- For databases initialized with the original discovery default, apply once.
UPDATE intelligence_settings
SET budgets = jsonb_set(budgets, '{run}', '10'::jsonb)
WHERE singleton AND budgets->'run' = '0.10'::jsonb;
