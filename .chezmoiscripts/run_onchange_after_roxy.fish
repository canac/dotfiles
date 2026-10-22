#!/usr/bin/env fish

if not security verify-cert -c ~/Library/Application\ Support/roxy/ca.pem
    roxy trust
end
