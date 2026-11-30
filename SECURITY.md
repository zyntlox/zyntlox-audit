# Security policy

## Reporting a vulnerability

Please report security problems privately by email to **hello@zyntlox.com**. Do not open a public issue for a vulnerability.

Include what you found, the version (`node dist/cli.js --version`), the steps to reproduce, and what you expect the impact to be. Reports are read and answered as quickly as possible. There is no bug bounty.

## What is in scope

The code in this repository: the engine (`src/engine`) and the terminal program (`src/cli`). Examples: a crash or a hang on hostile input (a crafted `robots.txt`, sitemap, HTML or JSON-LD), unbounded memory or time use, a way to make the tool send requests where it should not, or output that can be tricked into misleading terminal escape sequences.

## What to keep in mind when using it

- The tool sends requests from **your machine** to the URL you give it, and to the sitemap and pages that site points to. If you pass an address on a private network, it will request it. Run it only against sites you are allowed to test.
- It does not send results, URLs or usage data to Zyntlox or anyone else.
