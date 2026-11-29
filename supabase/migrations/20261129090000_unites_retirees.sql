-- Articles retirés à la main et articles en trop (prototype 2, étape P2-5 ;
-- cahier technique 3 et 5.7 ; RG-10, RG-11).
--
-- Une unité de la tournée sans placement dans la version est dans la zone
-- « Articles à placer ». Elle y est pour l'une de deux raisons :
-- - « en trop » : le dernier calcul, ou un « Placer », ne lui a trouvé
--   aucune place. Le bandeau de dépassement ne compte que celles-là (RG-10) ;
-- - « retirée à la main » : le préparateur l'a sortie du camion. Elle n'est
--   pas un dépassement.
-- Les placements ne suffisent pas à les distinguer : une unité sans place
-- n'a justement pas de placement. La version garde donc la liste des unités
-- retirées à la main ; toute autre unité sans placement est en trop.
--
-- Une colonne jsonb plutôt qu'une table : la liste se lit et s'écrit toujours
-- en entier, avec la version, par la fonction ajuster_plan. Une unité de la
-- liste qui n'existe plus (ligne supprimée, reportée en liste d'attente) est
-- simplement ignorée à la lecture.

-- ---------------------------------------------------------------------------
-- Unités retirées à la main
-- ---------------------------------------------------------------------------
-- Un tableau de { ligne_commande_id, numero_unite } ; vide pour une version
-- calculée, et pour les versions enregistrées avant cette migration : leurs
-- unités sans placement restent « en trop », comme avant.
alter table public.plan_chargement
  add column unites_retirees jsonb not null default '[]'::jsonb
  constraint plan_chargement_unites_retirees_tableau
    check (jsonb_typeof(unites_retirees) = 'array');

comment on column public.plan_chargement.unites_retirees is
  'Unités sans placement retirées à la main (ligne_commande_id, numero_unite) ; les autres unités sans placement sont en trop (RG-10).';

-- ajuster_plan s'exécute avec les droits du rôle anon (SECURITY INVOKER) : il
-- doit pouvoir modifier cette colonne, et seulement elle en plus des deux
-- précédentes. La politique de modification plan_chargement_modification
-- existe déjà. V1 sans compte (RG-17) : politique ouverte, à durcir avec les
-- comptes.
grant update (unites_retirees) on public.plan_chargement to anon;

-- ---------------------------------------------------------------------------
-- Motif « retiré à la main » dans la liste d'attente (RG-11)
-- ---------------------------------------------------------------------------
-- Un article retiré à la main peut être reporté depuis la zone « Articles à
-- placer ». Ce n'est ni un dépassement ni un signalement : il a son motif.
-- La contrainte CHECK du schéma initial, sans nom, a reçu le nom par défaut
-- de PostgreSQL ; on la remplace par une contrainte nommée. Les fonctions
-- reporter_articles et reporter_commande prennent le motif en texte : rien à
-- changer chez elles, la contrainte suffit à refuser un motif inconnu.
alter table public.element_attente drop constraint element_attente_motif_check;
alter table public.element_attente
  add constraint element_attente_motif_connu
  check (motif in ('depassement', 'retire_a_la_main', 'signalement'));

-- ---------------------------------------------------------------------------
-- ajuster_plan, avec la liste des unités retirées
-- ---------------------------------------------------------------------------
--
-- Même fonction que dans la migration du 19 novembre, avec un troisième
-- paramètre :
-- - p_unites_retirees : tableau JSON de { ligne_commande_id, numero_unite },
--   qui remplace la liste de la version.
--
-- Refus en plus (rien n'est changé) :
-- - une unité à la fois placée et retirée : 23514 (traduit en « contrainte »).
drop function public.ajuster_plan(uuid, jsonb);

create function public.ajuster_plan(
  p_plan_id uuid,
  p_placements jsonb,
  p_unites_retirees jsonb
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_plan public.plan_chargement;
  v_gardes uuid[];
  v_placement jsonb;
begin
  -- Verrou sur la version : deux ajustements simultanés passent l'un après
  -- l'autre, sans se mélanger.
  select * into v_plan from public.plan_chargement where id = p_plan_id for update;
  if not found then
    raise exception 'plan_introuvable' using errcode = 'P0002';
  end if;
  if exists (
    select 1 from public.plan_chargement
    where tournee_id = v_plan.tournee_id and version > v_plan.version
  ) then
    raise exception 'plan_pas_dernier' using errcode = '23514';
  end if;

  if jsonb_typeof(p_unites_retirees) <> 'array' then
    raise exception 'unites_retirees_invalides' using errcode = '23514';
  end if;

  -- Une unité retirée n'a pas de placement.
  if exists (
    select 1
    from jsonb_array_elements(p_unites_retirees) as r
    join jsonb_array_elements(p_placements) as p
      on p ->> 'ligne_commande_id' = r ->> 'ligne_commande_id'
     and (p ->> 'numero_unite')::integer = (r ->> 'numero_unite')::integer
  ) then
    raise exception 'unite_placee_et_retiree' using errcode = '23514';
  end if;

  -- Les placements gardés doivent tous appartenir à cette version.
  select coalesce(array_agg((p ->> 'id')::uuid), '{}')
    into v_gardes
    from jsonb_array_elements(p_placements) as p
    where p ->> 'id' is not null;
  if exists (
    select 1 from unnest(v_gardes) as g(id)
    where not exists (
      select 1 from public.placement pl where pl.id = g.id and pl.plan_id = p_plan_id
    )
  ) then
    raise exception 'placement_introuvable' using errcode = 'P0002';
  end if;

  -- Les unités remises doivent être des lignes d'une commande de la tournée.
  if exists (
    select 1 from jsonb_array_elements(p_placements) as p
    where p ->> 'id' is null
      and not exists (
        select 1
        from public.ligne_commande l
        join public.commande c on c.id = l.commande_id
        where l.id = (p ->> 'ligne_commande_id')::uuid
          and c.tournee_id = v_plan.tournee_id
      )
  ) then
    raise exception 'ligne_introuvable' using errcode = 'P0002';
  end if;

  -- Unités retirées (leurs signalements suivent par cascade).
  delete from public.placement
    where plan_id = p_plan_id and not (id = any (v_gardes));

  for v_placement in select value from jsonb_array_elements(p_placements) loop
    if v_placement ->> 'id' is null then
      insert into public.placement (
        plan_id, ligne_commande_id, numero_unite, x, y, z, orientation, rang, statut
      ) values (
        p_plan_id,
        (v_placement ->> 'ligne_commande_id')::uuid,
        (v_placement ->> 'numero_unite')::integer,
        (v_placement ->> 'x')::integer,
        (v_placement ->> 'y')::integer,
        (v_placement ->> 'z')::integer,
        v_placement ->> 'orientation',
        (v_placement ->> 'rang')::integer,
        coalesce(v_placement ->> 'statut', 'a_faire')
      );
    else
      update public.placement set
        x = (v_placement ->> 'x')::integer,
        y = (v_placement ->> 'y')::integer,
        z = (v_placement ->> 'z')::integer,
        orientation = v_placement ->> 'orientation',
        rang = (v_placement ->> 'rang')::integer
      where id = (v_placement ->> 'id')::uuid;
    end if;
  end loop;

  -- Le rang est vérifié maintenant plutôt qu'à la validation de la
  -- transaction : l'erreur remonte ainsi de la fonction, avec son code.
  set constraints public.placement_rang_unique immediate;

  update public.plan_chargement
    set ajuste_a_la_main = true, unites_retirees = p_unites_retirees
    where id = p_plan_id;

  return jsonb_build_object(
    'plan', (select to_jsonb(pc) from public.plan_chargement pc where pc.id = p_plan_id),
    'placements', (
      select coalesce(jsonb_agg(to_jsonb(pl) order by pl.rang), '[]'::jsonb)
      from public.placement pl where pl.plan_id = p_plan_id
    )
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Droits d'exécution
-- ---------------------------------------------------------------------------
-- Comme pour la fonction qu'elle remplace : EXECUTE retiré à PUBLIC, accordé
-- au seul rôle anon (V1 sans compte, RG-17 ; à passer au rôle authenticated
-- quand les comptes arriveront).
revoke execute on function public.ajuster_plan(uuid, jsonb, jsonb) from public;
grant execute on function public.ajuster_plan(uuid, jsonb, jsonb) to anon;
