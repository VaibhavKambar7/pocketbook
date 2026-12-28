#!/bin/sh
# Opens local http://localhost:8090 -> Pocketbook on EC2 via SSH tunnel.
# Laptop-only access: Pocketbook listens on 127.0.0.1:8090 on the EC2 host and
# nothing is published publicly. Keep this tunnel open while using the app.
exec ssh -i "${POCKETBOOK_SSH_KEY:-$HOME/Desktop/swing-aws-access/hacking.pem}" \
  -o IdentitiesOnly=yes \
  -o UserKnownHostsFile="${POCKETBOOK_KNOWN_HOSTS:-$HOME/Desktop/swing-aws-access/known_hosts}" \
  -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes \
  -N -L 127.0.0.1:8090:127.0.0.1:8090 ubuntu@16.179.124.95
