# Mail provisioner

Creates `username@tahti.live` mailboxes on the vimage6 docker-mailserver
when an artist or board member presses **Activate** in Studio → Mail.

- Listens on the LAN address only (`192.168.2.105:8471`), accepts calls from
  vimage only (`PROVISION_ALLOWED_IPS`), with a bearer token.
- One operation: `POST /mailboxes {address, password}`. 201 created,
  409 already exists, 400 anything off the one domain.
- The API generates the password and keeps it encrypted
  (`User.personalMailPassEnc`); people never see it and log in to nothing
  but Tahti.

## Install on vimage6

It runs as a container with the host network (so it binds the LAN address
and sees the caller's IP) and the Docker socket (so it can run `setup` in the
mailserver container), restarted with Docker like the mailserver itself.

```sh
cd ~/infra/mail/provisioner          # provisioner.py + Dockerfile, mode 700
# env (mode 600):
#   PROVISION_TOKEN=<same as the API's PERSONAL_MAIL_PROVISION_TOKEN>
#   PROVISION_ALLOWED_IPS=192.168.2.100
#   PROVISION_BIND=192.168.2.105
#   PROVISION_PORT=8471
docker build -t tahti-mail-provisioner .
docker run -d --name tahti-mail-provisioner --restart unless-stopped \
  --network host --env-file env \
  -v /var/run/docker.sock:/var/run/docker.sock tahti-mail-provisioner
```

Then set `PERSONAL_MAIL_PROVISION_URL=http://192.168.2.105:8471` and the
token in the prod `stack.env` and recreate the API.
