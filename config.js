// 公開設定：這三個值都可以公開放在網頁上，不是機密。
// 機密（service_role 金鑰、VAPID 私鑰、氣象署金鑰）只放在 Supabase 的函式密鑰裡，絕對不要寫在這裡。
window.APP_CONFIG = {
  SUPABASE_URL: 'https://tcxcerpwopgzjhqisuak.supabase.co',
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRjeGNlcnB3b3BnempocWlzdWFrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU5NTYzOTUsImV4cCI6MjExMTUzMjM5NX0.WVwY_IKlQh-Iu27ygwjWYA3y0DHOJdqW_9BpIYDbi9w',
  VAPID_PUBLIC_KEY: 'BMugR-Z9CRJJcDuXAzkTmLy9sUhw_PyC2i2umX3ywZ7pR2wHz1jKPFQx6wbL1fjtRTZMemdAwu5HKajDkfFocS4',
};
