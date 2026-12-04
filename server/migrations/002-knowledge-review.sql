UPDATE runs
SET status='superseded', finished=coalesce(finished, now())
WHERE status='ready' AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(suggestions) AS suggestion
    WHERE suggestion->>'action' IN ('add','modify')
      AND coalesce(btrim(suggestion->>'non_code_context'), '')=''
);
