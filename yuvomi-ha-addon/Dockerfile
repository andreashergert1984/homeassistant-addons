ARG BUILD_FROM
FROM ${BUILD_FROM}

LABEL \
    io.hass.name="Yuvomi Family Planner" \
    io.hass.description="Self-hosted family planner (upstream Yuvomi image)" \
    io.hass.type="addon" \
    maintainer="Andreas Hergert <andreashergert1984@googlemail.com>"

COPY terminal /terminal
RUN cd /terminal && npm install --omit=dev --no-audit --no-fund && chown -R node:node /terminal

COPY run.sh /run-addon.sh
RUN chmod +x /run-addon.sh

# The Supervisor watchdog restarts the add-on when the container turns unhealthy
HEALTHCHECK --interval=30s --timeout=10s --start-period=60s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

ENTRYPOINT ["/run-addon.sh"]
CMD ["node", "server/index.js"]
