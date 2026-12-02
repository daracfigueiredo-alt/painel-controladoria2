-- 0066 — Triagem: inteiro teor da intimação (27/11/2026)
-- Pedido da controladoria: tratar a intimação no painel lendo o inteiro teor. A wf_triagem_dados devolvia só os
-- primeiros 600 caracteres ("resumo"); nas comunicações do CNJ que chegam como página HTML (eproc), isso era só o
-- cabeçalho de estilos. Passa a devolver o texto inteiro (o painel converte o HTML em texto legível).
-- Padrão das 0033/0034: replace de trechos-âncora na definição atual; idempotente pelo marcador; aborta sem âncora.
do $$
declare d text := pg_get_functiondef('public.wf_triagem_dados(text,text)'::regprocedure);
begin
  if position('0066: inteiro teor' in d) > 0 then return; end if;
  if position('''resumo'', left(c.texto, 600)' in d) = 0 or position('''resumo'', left(coalesce(p.resumo, p.teor), 600)' in d) = 0 then
    raise exception '0066: âncora não encontrada em wf_triagem_dados';
  end if;
  d := replace(d, '''resumo'', left(c.texto, 600)', '''resumo'', c.texto /* 0066: inteiro teor */');
  d := replace(d, '''resumo'', left(coalesce(p.resumo, p.teor), 600)', '''resumo'', coalesce(p.teor, p.resumo)');
  execute d;
end $$;
