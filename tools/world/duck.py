"""DuckDB connection that can read Overture Maps files straight from the public S3 bucket, through the workspace proxy."""
import os
import urllib.parse as u

import duckdb

RELEASE = "2026-12-16.0"
BUILDINGS = f"s3://overturemaps-us-west-2/release/{RELEASE}/theme=buildings/type=building/*"


def connect():
    con = duckdb.connect()
    con.execute("INSTALL httpfs; LOAD httpfs;")
    con.execute("SET s3_region='us-west-2'")
    px = os.environ.get("HTTPS_PROXY", "")
    if px:
        p = u.urlparse(px)
        con.execute(f"SET http_proxy='{p.hostname}:{p.port}'")
        if p.username:
            con.execute(f"SET http_proxy_username='{u.unquote(p.username)}'")
            con.execute(f"SET http_proxy_password='{u.unquote(p.password or '')}'")
    ca = os.path.expanduser("~/.ccr/ca-bundle.crt")
    if os.path.exists(ca):
        con.execute(f"SET ca_cert_file='{ca}'")
    else:
        try:
            import certifi
            con.execute(f"SET ca_cert_file='{certifi.where()}'")
        except Exception:
            pass
    return con
