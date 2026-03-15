const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const HF_INFERENCE_BASE = 'https://router.huggingface.co/hf-inference';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const apiKey = Deno.env.get('HUGGINGFACE_API_KEY');
  if (!apiKey) {
    return new Response(
      JSON.stringify({ error: 'HUGGINGFACE_API_KEY not configured' }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }

  try {
    const payload = await req.json();
    const { model, body, mode } = payload;

    if (!model || typeof model !== 'string') {
      return new Response(
        JSON.stringify({ error: 'Missing or invalid "model" field' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    let targetUrl: string;
    let requestBody: string;

    if (mode === 'chat') {
      // Model-scoped chat completions endpoint (OpenAI-compatible)
      targetUrl = `${HF_INFERENCE_BASE}/models/${model}/v1/chat/completions`;
      requestBody = JSON.stringify({
        ...body,
      });
    } else {
      // Classic inference API (classification, etc.)
      targetUrl = `${HF_INFERENCE_BASE}/models/${model}`;
      requestBody = JSON.stringify(body);
    }

    console.log(`[huggingface-proxy] mode=${mode || 'classic'} model=${model} url=${targetUrl}`);

    const response = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: requestBody,
    });

    const data = await response.text();

    if (!response.ok) {
      console.error(`[huggingface-proxy] Upstream error: status=${response.status} mode=${mode || 'classic'} model=${model} url=${targetUrl} body=${data.slice(0, 500)}`);
    }

    return new Response(data, {
      status: response.status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return new Response(
      JSON.stringify({ error: `Proxy error: ${msg}` }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});
