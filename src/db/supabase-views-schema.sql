-- View tracking for notes

-- Create page_views table
CREATE TABLE IF NOT EXISTS public.page_views (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  page_path TEXT NOT NULL,
  view_count INTEGER DEFAULT 1,
  last_viewed_at TIMESTAMPTZ DEFAULT NOW(),
  created_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(page_path)
);

-- Create index for faster lookups
CREATE INDEX IF NOT EXISTS page_views_path_idx ON public.page_views(page_path);

-- Enable RLS but allow public access
ALTER TABLE public.page_views ENABLE ROW LEVEL SECURITY;

-- Drop existing policies if they exist
DROP POLICY IF EXISTS "Allow public read access" ON public.page_views;
DROP POLICY IF EXISTS "Allow public insert/update" ON public.page_views;

-- Policy to allow anyone to read view counts
CREATE POLICY "Allow public read access"
  ON public.page_views
  FOR SELECT
  USING (true);

-- Only the function below writes the counts
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.page_views FROM anon, authenticated;

-- Function to increment view count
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
