# cf_ai_proj
cloud flare based small AI project

Steps to run :

npm install
npx wrangler dev
curl http://localhost:8787/api/chat \
  -H "Content-Type: application/json" \
  -d '{"sessionId": "test", "message": "hello"}'


To deploy use 

npx wrangler deploy



