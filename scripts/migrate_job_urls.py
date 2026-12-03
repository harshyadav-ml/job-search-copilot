import sqlite3
from urllib.parse import quote_plus

def get_clean_url(url, fallback, source, title, company):
    raw = (url or fallback or "").strip()
    s = (source or "").lower().strip()
    t = (title or "").strip()
    c = (company or "").strip()
    
    query = f"{t} {c}".strip()
    enc_q = quote_plus(query) if query else "software engineer"
    
    def platform_search():
        if s == "naukri":
            return f"https://www.naukri.com/jobs-in-india?k={enc_q}"
        elif s == "wellfound":
            return f"https://wellfound.com/jobs?q={enc_q}"
        elif s == "remoteok":
            t_enc = quote_plus(t) if t else enc_q
            return f"https://remoteok.com/remote-jobs?q={t_enc}"
        search_term = f"{query} job {s}".strip()
        gq = quote_plus(search_term)
        return f"https://www.google.com/search?q={gq}"

    if not raw or raw in ("#", "/", "null", "undefined") or "example.com" in raw.lower() or "placeholder" in raw.lower():
        return platform_search()
        
    if raw.startswith("//"):
        raw = f"https:{raw}"
        
    if not (raw.startswith("http://") or raw.startswith("https://")):
        if any(raw.startswith(p) for p in ("www.", "naukri.com", "wellfound.com", "remoteok.com", "remoteok.io")):
            raw = f"https://{raw}"
        else:
            clean_path = raw if raw.startswith("/") else f"/{raw}"
            if s == "naukri" or "job-listings" in raw:
                raw = f"https://www.naukri.com{clean_path}"
            elif s == "wellfound" or "/jobs/" in raw or "/role/" in raw:
                raw = f"https://wellfound.com{clean_path}"
            elif s == "remoteok" or "remote-jobs" in raw:
                raw = f"https://remoteok.com{clean_path}"
            else:
                stripped = raw.lstrip("/")
                raw = f"https://{stripped}"

    bare_domains = {
        "https://www.naukri.com", "https://naukri.com",
        "https://wellfound.com", "https://wellfound.com/",
        "https://remoteok.com", "https://remoteok.io"
    }
    if raw.rstrip("/").lower() in bare_domains:
        return platform_search()

    return raw

def main():
    conn = sqlite3.connect("./db/dev.db")
    cur = conn.cursor()
    cur.execute("SELECT job_id, title, company, source, url, apply_url FROM jobs")
    rows = cur.fetchall()

    updated = 0
    for job_id, title, company, source, url, apply_url in rows:
        clean_url = get_clean_url(url, apply_url, source, title, company)
        clean_apply = get_clean_url(apply_url, url, source, title, company)
        if clean_url != url or clean_apply != apply_url:
            print(f"Updating {job_id} ({source}): \n  OLD url: {url} -> NEW: {clean_url}\n  OLD apply: {apply_url} -> NEW: {clean_apply}")
            cur.execute("UPDATE jobs SET url = ?, apply_url = ? WHERE job_id = ?", (clean_url, clean_apply, job_id))
            updated += 1

    conn.commit()
    conn.close()
    print(f"Total updated: {updated}")

if __name__ == "__main__":
    main()
