Live MCP URL: https://learn-mcp-step-01.muhammadusmangm.workers.dev/mcp

# Step 01: Hello World — Notes

## Run, Test, and Deploy

```bash
nvm use
cd step-01-hello-world
npm install
npm run typecheck
npm test
npm run dev       # local server at http://localhost:8787/mcp
npm run deploy    # deploy Worker learn-mcp-step-01 to Cloudflare
```

### Local Inspection (MCP Inspector)
With `npm run dev` running in one terminal, open a second terminal:
```bash
nvm use
npx @modelcontextprotocol/inspector
```
Connect with **Streamable HTTP** to `http://localhost:8787/mcp`, then run `tools/list` and `tools/call` on `greet` and `get_time`.

## In My Words
A Stockroom's MCP server right now at its very first step so it keep things simple give it a name and it will greeet that person or give it a timezone and it will tell you the exact time in that timezone. At this point it's just a simple way to check a connection works before any bigger feature comes along.

## Reflection
- **What I learned:** How to build a remote MCP server with tools like greet or get_time and connect it to Claude and GPT as custom plugins.
- **What was hard and how I got past it:** Probably getting the client to connect to the remote server and find it tools, I got past it by testing each tool with simple request until both both tools replied correctly.
- **What I will learn next on my own:** How to secure the server with authentication as this one work without any auth and then add tools that work with actual data.
