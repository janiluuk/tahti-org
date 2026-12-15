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

```sh
install -m 755 provisioner.py ~/infra/mail/provisioner/provisioner.py
# ~/infra/mail/provisioner/env (mode 600):
#   PROVISION_TOKEN=<same as the API's PERSONAL_MAIL_PROVISION_TOKEN>
#   PROVISION_ALLOWED_IPS=<vimage LAN address>
sudo cp tahti-mail-provisioner.service /etc/systemd/system/
sudo systemctl enable --now tahti-mail-provisioner
```

Then set `PERSONAL_MAIL_PROVISION_URL=http://192.168.2.105:8471` and the
token in the prod `stack.env` and recreate the API.
