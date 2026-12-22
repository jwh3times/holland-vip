### Security

- The Content Security Policy no longer allows `blob:` images, which nothing on the site uses.
  Images load only from the site itself and `data:` URLs, the policy agreed for both sites (#364).
- The production smoke check now holds the 404 page to the same policy and security headers as the
  homepage, and reads a repeated policy directive as browsers do, by its first occurrence. Before, a
  wildcard placed ahead of the intended directive passed (#364).
