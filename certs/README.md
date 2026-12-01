# certs/

## rds-global-bundle.pem

The public certificate bundle for Amazon RDS in all commercial AWS Regions. It holds
root CA certificates only, no private keys and nothing secret.

- **Source:** https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem, linked
  from the RDS guide, "Using SSL/TLS to encrypt a connection to a DB instance"
  (https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html).
- **Downloaded:** 1 December 2026 (server `Last-Modified`: 14 October 2026).
- **Checked:** 114 PEM certificates, all self-signed root CAs, none expired (earliest
  expiry 2061). Both Node's `crypto.X509Certificate` and `openssl` parse all 114. It
  includes the three Sydney roots: "Amazon RDS ap-southeast-2 Root CA RSA2048 G1",
  "... RSA4096 G1" and "... ECC384 G1". RSA2048 G1 is the default CA for new RDS
  instances.
- **SHA-256:** `90a6f1a7978a1b1b096dca6c57511ca48d3b8cf052f8e704baf358f34ea2f21b`

### Why it is here

With `DB_SSL=true`, `src/db.js` connects to RDS over TLS and verifies the server
certificate against this file (`rejectUnauthorized: true`, `ca` = this bundle). RDS
server certificates are signed by Amazon's RDS CAs, which are not in Node's default
trust store. Without the file, `src/db.js` logs a warning and verification fails unless
`NODE_EXTRA_CA_CERTS` points at the bundle.

The file is committed and goes into the deployment zip (`npm run zip`), so the
Beanstalk instances do not download anything at boot.

### Refreshing it

RDS rotates each database's server certificate automatically, and the roots in this
bundle are valid for decades, so routine refreshes are not needed. Refresh it when AWS
announces a new root CA, or when connections fail with a certificate error such as
`self-signed certificate in certificate chain`.

```bash
curl -fsS --proto '=https' -o /tmp/global-bundle.pem \
  https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
grep -c 'BEGIN CERTIFICATE' /tmp/global-bundle.pem   # expect about 100 or more
node -e 'const {X509Certificate}=require("node:crypto");const t=require("node:fs").readFileSync(process.argv[1],"utf8");const b=t.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);b.forEach(c=>new X509Certificate(c));console.log(b.length+" certificates parsed")' /tmp/global-bundle.pem
mv /tmp/global-bundle.pem certs/rds-global-bundle.pem
```

Then update the date, count and SHA-256 above (`shasum -a 256 certs/rds-global-bundle.pem`),
commit, and deploy. The RDS guide says to trust only the root certificates, not
intermediates, so that automatic server-certificate rotation keeps working; the global
bundle already follows that.
