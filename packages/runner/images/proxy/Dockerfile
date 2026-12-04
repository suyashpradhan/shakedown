# Shakedown's recording proxy: mitmproxy plus one addon (shakedown_proxy.py).
# Pinned by digest so every build gets the same mitmproxy (ADR 0018).
FROM mitmproxy/mitmproxy:12.3.1@sha256:2711066c855659b5af8b1dbb84494ed3eff69b42ece439c60b4fe09a2db829d4

# /config/proxy.json is copied in by the runner before the container starts.
# /records is where the addon writes http.jsonl; the runner copies it out.
RUN mkdir -p /config /records && chown mitmproxy:mitmproxy /records

COPY shakedown_proxy.py /opt/shakedown/shakedown_proxy.py

EXPOSE 8080

# Run as `mitmproxy` from the start. The base image's entrypoint starts as root
# to run usermod and gosu, which only matter for bind-mounted config folders;
# skipping it lets the runner drop every capability (ADR 0020).
ENTRYPOINT []
USER mitmproxy
ENV HOME=/home/mitmproxy

#   connection_strategy=lazy  don't connect upstream before the addon has allowed the request
#   flow_detail=0             don't log URLs or headers; the addon records what's needed
#   http3=false               HTTP/1.1 and HTTP/2 only
CMD ["mitmdump", \
     "--scripts", "/opt/shakedown/shakedown_proxy.py", \
     "--listen-host", "0.0.0.0", "--listen-port", "8080", \
     "--set", "connection_strategy=lazy", \
     "--set", "flow_detail=0", \
     "--set", "termlog_verbosity=warn", \
     "--set", "http3=false"]
