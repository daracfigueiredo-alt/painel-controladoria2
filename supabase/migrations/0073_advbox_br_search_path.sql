-- 0073 (01/12/2026): alerta do Supabase depois da 0072 — a função auxiliar _br (data -> dd/mm/aaaa) ficou sem
-- search_path fixo. Ela não lê tabelas, mas a regra do projeto vale para todas as funções.
alter function public._br(date) set search_path = public;
