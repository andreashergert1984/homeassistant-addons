# Echo Server Home Assistant Add-on Dockerfile
FROM python:3.13-slim-trixie

RUN pip install --no-cache-dir flask==3.1.3

COPY server.py /server.py
COPY run.sh /run.sh
RUN chmod +x /run.sh

ENTRYPOINT ["/run.sh"]
