#!/usr/bin/env fish

sudo mkdir -p /etc/resolver
echo "nameserver 1.1.1.1" | sudo tee /etc/resolver/rds.amazonaws.com >/dev/null

# Wildcard the Cellar path so the rule survives upgrades
set sudoers (mktemp)
sshuttle --sudoers-no-modify | string replace --regex 'Cellar/sshuttle/\S+/site-packages' 'Cellar/sshuttle/*/site-packages' >$sudoers
visudo -cqf $sudoers
and sudo install -m 0440 -o root -g wheel $sudoers /etc/sudoers.d/sshuttle
rm $sudoers
