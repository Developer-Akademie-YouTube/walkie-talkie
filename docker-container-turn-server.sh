# TURN Server für WebRTC Connection aufsetzen

# evtl. alten Container weg
docker rm -f coturn-local 2>/dev/null || true

# offizielles Multi-Arch-Image ziehen & starten
docker run -d --name coturn-local --restart unless-stopped \
  -p 3478:3478/tcp -p 3478:3478/udp \
  -p 49160-49170:49160-49170/tcp -p 49160-49170:49160-49170/udp \
  coturn/coturn:latest \
  -n --no-cli --no-tls --no-dtls \
  --realm local \
  --listening-port 3478 \
  --min-port 49160 --max-port 49170 \
  --user testuser:testpass \
  --log-file=stdout
