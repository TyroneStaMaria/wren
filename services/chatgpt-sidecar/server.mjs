import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { ChatGPTError } from '@siwc/local';

const efforts = new Set(['none', 'minimal', 'low', 'medium', 'high', 'xhigh']);
const invalidRequest = () => new ChatGPTError('invalid_request', 'Check the request and try again.');
const errorInfo = (error) => error instanceof ChatGPTError
  ? { code: error.code, message: error.message, status: error.status }
  : { code: 'sidecar_error', message: 'The ChatGPT connection could not complete the request.' };

async function readJson(request, limit) {
  if (request.headers['content-type'] !== 'application/json') throw invalidRequest();
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw invalidRequest();
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw invalidRequest();
    return value;
  } catch {
    throw invalidRequest();
  }
}

function json(response, value, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(value));
}

export function createChatGptServer({ client, secret, pendingBrowserUrl, openBrowser }) {
  const expected = Buffer.from(`Bearer ${secret}`);
  let signIn;
  let signInError;

  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    const authorization = Buffer.from(request.headers.authorization ?? '');
    if (request.headers.host !== `127.0.0.1:${server.address().port}` ||
        authorization.length !== expected.length || !timingSafeEqual(authorization, expected)) {
      response.writeHead(401).end();
      return;
    }

    try {
      switch (`${request.method} ${request.url}`) {
        case 'GET /session': {
          const { status, sharing, identity, error } = await client.getSession();
          json(response, {
            status: signIn ? 'connecting' : status,
            sharing,
            identity,
            error: (error && errorInfo(new ChatGPTError(error.code, error.message, error.retryable, error.status))) ?? signInError,
            canOpenBrowser: Boolean(signIn && pendingBrowserUrl()),
          });
          break;
        }
        case 'POST /signin': {
          const { reconsent } = await readJson(request, 1024);
          if (typeof reconsent !== 'boolean') throw invalidRequest();
          if (signIn) throw new ChatGPTError('connection_busy', 'Finish the current sign-in first.');
          signInError = undefined;
          signIn = client.signIn({ reconsent }).catch((error) => {
            if (!(error instanceof ChatGPTError && error.code === 'cancelled')) signInError = errorInfo(error);
          }).finally(() => { signIn = undefined; });
          json(response, null, 202);
          break;
        }
        case 'POST /signin/open': {
          const url = signIn && pendingBrowserUrl();
          if (!url) throw new ChatGPTError('no_sign_in', 'Start sign-in and wait for ChatGPT to be ready.');
          await openBrowser(url);
          json(response, null);
          break;
        }
        case 'POST /signin/complete-callback': {
          const { callbackUrl } = await readJson(request, 16 * 1024);
          const url = signIn && pendingBrowserUrl();
          if (!url || typeof callbackUrl !== 'string') throw invalidRequest();
          const authorizationUrl = new URL(url);
          const target = new URL(authorizationUrl.searchParams.get('redirect_uri'));
          let callback;
          try { callback = new URL(callbackUrl); } catch { throw invalidRequest(); }
          if (callback.origin !== target.origin || callback.pathname !== target.pathname ||
              callback.username || callback.password || callback.hash ||
              callback.searchParams.getAll('state').length !== 1 ||
              callback.searchParams.get('state') !== authorizationUrl.searchParams.get('state') ||
              callback.searchParams.getAll('code').length !== 1 || !callback.searchParams.get('code')) {
            throw new ChatGPTError('invalid_callback', 'Paste the full return URL from this sign-in.');
          }
          // Send the callback to the SDK listener, which verifies state and exchanges the code.
          const result = await fetch(callback, { redirect: 'error', signal: AbortSignal.timeout(5000) });
          await result.body?.cancel();
          if (!result.ok) throw new ChatGPTError('invalid_callback', 'This sign-in has expired. Start again.');
          json(response, null);
          break;
        }
        case 'POST /signin/cancel':
          client.cancelSignIn();
          await signIn;
          json(response, null);
          break;
        case 'POST /disconnect':
          await client.disconnect();
          signInError = undefined;
          json(response, null);
          break;
        case 'GET /models':
          json(response, await client.listModels());
          break;
        case 'POST /responses/stream': {
          const { input, model, reasoningEffort, includeReasoning } = await readJson(request, 18 * 1024 * 1024);
          if (typeof model !== 'string' || !model.trim() || model.length > 200 ||
              !Array.isArray(input) || input.length === 0 ||
              (reasoningEffort != null && !efforts.has(reasoningEffort)) ||
              typeof includeReasoning !== 'boolean') throw invalidRequest();

          const controller = new AbortController();
          response.on('close', () => controller.abort());
          response.writeHead(200, { 'Content-Type': 'text/event-stream' });
          response.flushHeaders();
          function emit(event) {
            controller.signal.throwIfAborted();
            response.write(`data: ${JSON.stringify(event)}\n\n`);
            if (response.writableLength > 1024 * 1024) {
              throw new ChatGPTError('slow_reader', 'Wren could not keep up with the response.');
            }
          }
          try {
            await client.streamResponse({
              input,
              model,
              reasoningEffort: reasoningEffort ?? undefined,
              signal: controller.signal,
              onDelta: (delta) => emit({ kind: 'text', delta }),
              onReasoningDelta: includeReasoning
                ? (delta) => emit({ kind: 'reasoning', delta })
                : undefined,
            });
            emit({ kind: 'done' });
          } catch (error) {
            if (!controller.signal.aborted) {
              response.write(`data: ${JSON.stringify({ kind: 'error', ...errorInfo(error) })}\n\n`);
            }
          } finally {
            response.end();
          }
          break;
        }
        default:
          response.writeHead(404).end();
      }
    } catch (error) {
      if (!response.headersSent) json(response, errorInfo(error), 400);
    }
  });
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  return server;
}
