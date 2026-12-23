-- Only the owner deletes strokes, chat messages and chat images as an admin,
-- and only increment_page_view changes the view counts. Run once; safe to run
-- again.
-- Anyone can sign up, so the role `authenticated` does not identify the owner.
-- The id is the one of short-links.sql.

-- Deletes
-- ============================================================

DROP POLICY IF EXISTS "Allow public delete" ON public.strokes;
DROP POLICY IF EXISTS "strokes_delete_authenticated" ON public.strokes;
DROP POLICY IF EXISTS "Allow authenticated delete all strokes" ON public.strokes;
DROP POLICY IF EXISTS "Allow owner delete" ON public.strokes;
CREATE POLICY "Allow owner delete" ON public.strokes
  FOR DELETE
  TO authenticated
  USING ((SELECT auth.uid()) = '269bc314-394c-4f4f-8013-7443f0dff615');

-- The undo of a visitor, as in secure-strokes-delete-own-only.sql. Without it,
-- nobody could undo on a database where that file has not run.
DROP POLICY IF EXISTS "Allow anon delete own strokes" ON public.strokes;
CREATE POLICY "Allow anon delete own strokes" ON public.strokes
  FOR DELETE
  TO anon
  USING (user_id = current_setting('request.headers', true)::json->>'x-user-id');
GRANT DELETE ON public.strokes TO anon, authenticated;

DROP POLICY IF EXISTS "Allow authenticated delete" ON public.chat_messages;
DROP POLICY IF EXISTS "Allow owner delete" ON public.chat_messages;
CREATE POLICY "Allow owner delete" ON public.chat_messages
  FOR DELETE
  TO authenticated
  USING ((SELECT auth.uid()) = '269bc314-394c-4f4f-8013-7443f0dff615');

DROP POLICY IF EXISTS "chat images admin delete" ON storage.objects;
CREATE POLICY "chat images admin delete" ON storage.objects
  FOR DELETE
  TO authenticated
  USING (bucket_id = 'chat-images' AND (SELECT auth.uid()) = '269bc314-394c-4f4f-8013-7443f0dff615');

-- View counts
-- ============================================================

DROP POLICY IF EXISTS "Allow public insert/update" ON public.page_views;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.page_views FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.increment_page_view(path TEXT)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  current_count INTEGER;
BEGIN
  IF path IS NULL OR char_length(path) NOT BETWEEN 1 AND 300 THEN
    RAISE EXCEPTION 'invalid_path' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.page_views AS views (page_path, view_count, last_viewed_at)
  VALUES (path, 1, NOW())
  ON CONFLICT (page_path)
  DO UPDATE SET
    view_count = views.view_count + 1,
    last_viewed_at = NOW()
  RETURNING views.view_count INTO current_count;

  RETURN current_count;
END;
$$;

-- Shape of a stroke
-- ============================================================
-- One row that cannot be drawn stops the drawing for every visitor. NOT VALID
-- leaves the rows that exist unchecked, so the constraint can always be added.

ALTER TABLE public.strokes DROP CONSTRAINT IF EXISTS strokes_shape_check;
ALTER TABLE public.strokes ADD CONSTRAINT strokes_shape_check CHECK (
  CASE WHEN jsonb_typeof(points) = 'array'
    THEN jsonb_array_length(points) BETWEEN 1 AND 20000
      AND NOT jsonb_path_exists(points, '$[*] ? (@.type() != "object")')
    ELSE false
  END
  AND width > 0 AND width <= 256
  AND char_length(color) <= 64
  AND char_length(canvas_id) <= 300
  AND char_length(stroke_id) <= 100
  AND char_length(user_id) <= 100
) NOT VALID;

-- Lists the existing strokes that break the constraint; expected: no row.
SELECT stroke_id, canvas_id, created_at
FROM public.strokes
WHERE CASE WHEN jsonb_typeof(points) = 'array' THEN jsonb_array_length(points) = 0 ELSE true END;
