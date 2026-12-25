/* Supabase connection settings.
 *   url     : Project URL, e.g. https://abcdefgh.supabase.co
 *   anonKey : the PUBLISHABLE key (starts with sb_publishable_). An older project may show an "anon" key instead (starts with eyJ). Either works here.
 * Both are meant to be public: the database is protected by the row level security rules in supabase/schema.sql.
 * Never put a secret key (sb_secret_...) or the service_role key here.
 */
window.CBK_CONFIG = {
  url: "https://YOUR-PROJECT-ID.supabase.co",
  anonKey: "YOUR-PUBLISHABLE-KEY"
};
