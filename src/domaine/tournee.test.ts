// Préparation d'une tournée (captures 01, 02 ; CF 4.1, 4.2, RG-07, RG-10).
import { describe, expect, it } from 'vitest'
import type { Commande, FicheArticle, LigneDeCommande, ModeleCamion } from './modele'
import {
  calculerPlan,
  deplacer,
  classerAPlacer,
  dispositionAjustee,
  lignesReportees,
  lirePlan,
  regrouperParLigne,
  retireesApres,
  referenceSuivante,
} from './tournee'
import { validerPlan } from './validateur'
import { preparerUnites } from './unites'

describe('referenceSuivante', () => {
  it('propose la référence qui suit la plus grande de l’année', () => {
    expect(referenceSuivante(['T-2026-118', 'T-2026-116', 'T-2025-301'], 2026)).toBe('T-2026-119')
  })

  it('commence à 001 pour une nouvelle année', () => {
    expect(referenceSuivante(['T-2026-118'], 2027)).toBe('T-2027-001')
  })
})

describe('deplacer', () => {
  it('RG-07 : avance une commande d’un rang dans l’ordre de livraison', () => {
    expect(deplacer(['a', 'b', 'c'], 2, -1)).toEqual(['a', 'c', 'b'])
  })

  it('RG-07 : recule une commande d’un rang', () => {
    expect(deplacer(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c'])
  })

  it('RG-07 : pose une commande glissée à une autre place', () => {
    expect(deplacer(['a', 'b', 'c', 'd'], 3, -3)).toEqual(['d', 'a', 'b', 'c'])
  })

  it('ne sort jamais de la liste et ne modifie pas la liste reçue', () => {
    const liste = ['a', 'b']
    expect(deplacer(liste, 0, -1)).toEqual(['a', 'b'])
    expect(deplacer(liste, 1, 5)).toEqual(['a', 'b'])
    expect(liste).toEqual(['a', 'b'])
  })
})

// --- Calcul du plan ----------------------------------------------------------------

const camion: ModeleCamion = {
  id: 'cam',
  nom: 'Porteur 7,2 m',
  longueur: 7200,
  largeur: 2400,
  hauteur: 2500,
}

const palette: FicheArticle = {
  id: 'art-pal',
  nom: 'Palette de parpaings 20 cm',
  famille: 'Maçonnerie',
  dimsEmballees: { l: 1200, w: 1000, h: 1050 },
  poids: 1225,
  fragile: false,
  orientations: ['aPlat'],
  forme: 'rectangulaire',
  porteur: true,
}

const commande = (id: string, rang: number): Commande => ({
  id,
  tourneeId: 't',
  numero: `CMD-${id}`,
  destination: id,
  rangLivraison: rang,
})

const ligne = (id: string, commandeId: string, quantite: number): LigneDeCommande => ({
  id,
  commandeId,
  articleId: 'art-pal',
  quantite,
  nu: false,
  poidsEstime: false,
})

describe('calculerPlan', () => {
  it('RG-07 : place chaque unité avec sa ligne, son numéro et un rang de chargement', () => {
    const commandes = [
      { commande: commande('c1', 1), lignes: [ligne('l1', 'c1', 1)] },
      { commande: commande('c2', 2), lignes: [ligne('l2', 'c2', 2)] },
    ]
    const { placements, enTrop } = calculerPlan(commandes, [palette], camion)

    expect(enTrop).toEqual([])
    expect(placements.map((p) => `${p.ligneCommandeId}-${p.numeroUnite}`).sort()).toEqual([
      'l1-1',
      'l2-1',
      'l2-2',
    ])
    expect(placements.map((p) => p.rang).sort()).toEqual([1, 2, 3])
    expect(placements.every((p) => p.statut === 'aFaire')).toBe(true)

    // Le plan enregistré respecte toutes les règles de placement.
    const unites = preparerUnites(
      commandes.map((c) => ({
        id: c.commande.id,
        rangLivraison: c.commande.rangLivraison ?? 0,
        lignes: c.lignes,
      })),
      [palette],
    )
    const plan = placements.map((p) => ({
      uniteId: `${p.ligneCommandeId}-${p.numeroUnite}`,
      x: p.x,
      y: p.y,
      z: p.z,
      orientation: p.orientation,
      rang: p.rang,
    }))
    expect(validerPlan(plan, unites, camion)).toEqual([])
  })

  it('RG-10 : rend les unités qui ne rentrent pas', () => {
    // 6 × 3 palettes au plancher au plus : 20 ne rentrent pas toutes.
    const commandes = [{ commande: commande('c1', 1), lignes: [ligne('l1', 'c1', 20)] }]
    const { placements, enTrop } = calculerPlan(commandes, [palette], camion)
    expect(placements.length + enTrop.length).toBe(20)
    expect(enTrop.length).toBeGreaterThan(0)
    expect(enTrop[0]).toMatchObject({ ligneCommandeId: 'l1', commandeId: 'c1' })
  })

  it('RG-11 : ignore une ligne reportée en liste d’attente, restée dans sa commande', () => {
    const commandes = [
      { commande: commande('c1', 1), lignes: [ligne('l1', 'c1', 1), ligne('l2', 'c1', 2)] },
    ]
    const { placements, enTrop } = calculerPlan(commandes, [palette], camion, new Set(['l2']))
    expect(enTrop).toEqual([])
    expect(placements.map((p) => p.ligneCommandeId)).toEqual(['l1'])
  })
})

// --- Relecture du plan enregistré -------------------------------------------------

describe('lirePlan', () => {
  const commandes = [
    { commande: commande('c1', 1), lignes: [ligne('l1', 'c1', 1)] },
    { commande: commande('c2', 2), lignes: [ligne('l2', 'c2', 2)] },
  ]
  const enregistre = (ligneCommandeId: string, numeroUnite: number, rang: number) => ({
    id: `p-${ligneCommandeId}-${numeroUnite}`,
    planId: 'plan',
    ligneCommandeId,
    numeroUnite,
    x: (rang - 1) * 1200,
    y: 0,
    z: 0,
    orientation: 'aPlat' as const,
    rang,
    statut: 'aFaire' as const,
  })

  it('retrouve l’unité de chaque placement enregistré, par sa ligne et son numéro', () => {
    const { placements, unites } = lirePlan(
      commandes,
      [palette],
      [enregistre('l2', 2, 1), enregistre('l1', 1, 2), enregistre('l2', 1, 3)],
    )
    expect(unites.map((u) => u.id)).toEqual(['l1-1', 'l2-1', 'l2-2'])
    expect(placements).toEqual([
      { uniteId: 'l2-2', x: 0, y: 0, z: 0, orientation: 'aPlat', rang: 1 },
      { uniteId: 'l1-1', x: 1200, y: 0, z: 0, orientation: 'aPlat', rang: 2 },
      { uniteId: 'l2-1', x: 2400, y: 0, z: 0, orientation: 'aPlat', rang: 3 },
    ])
  })

  it('RG-10 : une unité sans placement est à placer', () => {
    const { placements, aPlacer } = lirePlan(commandes, [palette], [enregistre('l1', 1, 1)])
    expect(placements.map((p) => p.uniteId)).toEqual(['l1-1'])
    expect(aPlacer.map((u) => u.id)).toEqual(['l2-1', 'l2-2'])
  })

  it('ignore un placement dont la ligne ou l’unité n’existe plus', () => {
    const { placements, aPlacer } = lirePlan(
      commandes,
      [palette],
      [enregistre('l1', 1, 1), enregistre('l1', 2, 2), enregistre('disparue', 1, 3)],
    )
    expect(placements.map((p) => p.uniteId)).toEqual(['l1-1'])
    expect(aPlacer).toHaveLength(2)
  })

  it('RG-11 : une ligne reportée n’est ni dans le plan ni à placer', () => {
    const { unites, placements, aPlacer } = lirePlan(
      commandes,
      [palette],
      [enregistre('l1', 1, 1), enregistre('l2', 1, 2)],
      new Set(['l2']),
    )
    expect(unites.map((u) => u.id)).toEqual(['l1-1'])
    expect(placements.map((p) => p.uniteId)).toEqual(['l1-1'])
    expect(aPlacer).toEqual([])
  })
})

// --- Report en liste d'attente -------------------------------------------------------

describe('lignesReportees', () => {
  it('RG-11 : retient les lignes citées par un élément en attente, pas les commandes entières', () => {
    const element = (id: string, ligneCommandeId: string | null) => ({
      id,
      commandeId: 'c1',
      ligneCommandeId,
      tourneeOrigineId: 't',
      rangOrigine: 1,
      motif: 'depassement' as const,
      reporteLe: '2026-11-16T08:00:00Z',
    })
    expect(lignesReportees([element('e1', 'l2'), element('e2', null)])).toEqual(new Set(['l2']))
  })
})

describe('regrouperParLigne', () => {
  it('RG-11 : compte les unités à reporter de chaque ligne, dans l’ordre des unités', () => {
    const unites = preparerUnites(
      [
        { id: 'c1', rangLivraison: 1, lignes: [ligne('l1', 'c1', 3)] },
        { id: 'c2', rangLivraison: 2, lignes: [ligne('l2', 'c2', 1)] },
      ],
      [palette],
    )
    // Dans le désordre : l1-3, l2-1, l1-1.
    const choisies = ['l1-3', 'l2-1', 'l1-1'].flatMap((id) => unites.filter((u) => u.id === id))
    expect(regrouperParLigne(choisies)).toEqual([
      { ligneCommandeId: 'l1', commandeId: 'c1', quantite: 2 },
      { ligneCommandeId: 'l2', commandeId: 'c2', quantite: 1 },
    ])
  })
})

describe('dispositionAjustee (cahier technique 5.18)', () => {
  const commandes = [
    { commande: commande('c1', 1), lignes: [ligne('l1', 'c1', 1)] },
    { commande: commande('c2', 2), lignes: [ligne('l2', 'c2', 2)] },
  ]
  const enregistres = [
    {
      id: 'p-l1-1',
      planId: 'plan',
      ligneCommandeId: 'l1',
      numeroUnite: 1,
      x: 0,
      y: 0,
      z: 0,
      orientation: 'aPlat' as const,
      rang: 1,
      statut: 'charge' as const,
    },
    {
      id: 'p-l2-1',
      planId: 'plan',
      ligneCommandeId: 'l2',
      numeroUnite: 1,
      x: 1200,
      y: 0,
      z: 0,
      orientation: 'aPlat' as const,
      rang: 2,
      statut: 'aFaire' as const,
    },
  ]
  const { unites } = lirePlan(commandes, [palette], enregistres)

  it('RG-08 : garde l’identifiant et le statut d’un placement déplacé, avec sa nouvelle position et son rang', () => {
    const disposition = dispositionAjustee(
      [
        { uniteId: 'l2-1', x: 0, y: 1400, z: 0, orientation: 'aPlat', rang: 1 },
        { uniteId: 'l1-1', x: 0, y: 0, z: 0, orientation: 'aPlat', rang: 2 },
      ],
      enregistres,
      unites,
      [],
    ).placements
    expect(disposition).toEqual([
      {
        id: 'p-l2-1',
        ligneCommandeId: 'l2',
        numeroUnite: 1,
        x: 0,
        y: 1400,
        z: 0,
        orientation: 'aPlat',
        rang: 1,
        statut: 'aFaire',
      },
      {
        id: 'p-l1-1',
        ligneCommandeId: 'l1',
        numeroUnite: 1,
        x: 0,
        y: 0,
        z: 0,
        orientation: 'aPlat',
        rang: 2,
        statut: 'charge',
      },
    ])
  })

  it('RG-08 : une unité remise depuis la zone n’a pas d’identifiant, et reste à faire', () => {
    const disposition = dispositionAjustee(
      [
        { uniteId: 'l1-1', x: 0, y: 0, z: 0, orientation: 'aPlat', rang: 1 },
        { uniteId: 'l2-2', x: 2400, y: 0, z: 0, orientation: 'aPlat', rang: 2 },
      ],
      enregistres,
      unites,
      [],
    ).placements
    expect(disposition[1]).toEqual({
      ligneCommandeId: 'l2',
      numeroUnite: 2,
      x: 2400,
      y: 0,
      z: 0,
      orientation: 'aPlat',
      rang: 2,
      statut: 'aFaire',
    })
  })

  it('RG-08 : une unité retirée n’apparaît plus dans la disposition', () => {
    const disposition = dispositionAjustee(
      [{ uniteId: 'l1-1', x: 0, y: 0, z: 0, orientation: 'aPlat', rang: 1 }],
      enregistres,
      unites,
      [],
    ).placements
    expect(disposition.map((p) => p.id)).toEqual(['p-l1-1'])
  })

  it('RG-10 : enregistre les unités retirées à la main par leur ligne et leur numéro', () => {
    const { unitesRetirees } = dispositionAjustee(
      [{ uniteId: 'l1-1', x: 0, y: 0, z: 0, orientation: 'aPlat', rang: 1 }],
      enregistres,
      unites,
      ['l2-1'],
    )
    expect(unitesRetirees).toEqual([{ ligneCommandeId: 'l2', numeroUnite: 1 }])
  })

  it('RG-10 : une unité remise dans le camion n’est plus retirée', () => {
    const { unitesRetirees } = dispositionAjustee(
      [
        { uniteId: 'l1-1', x: 0, y: 0, z: 0, orientation: 'aPlat', rang: 1 },
        { uniteId: 'l2-1', x: 1200, y: 0, z: 0, orientation: 'aPlat', rang: 2 },
      ],
      enregistres,
      unites,
      ['l2-1', 'l2-2'],
    )
    expect(unitesRetirees).toEqual([{ ligneCommandeId: 'l2', numeroUnite: 2 }])
  })
})

describe('articles en trop et articles retirés à la main (RG-10, cahier technique 5.7)', () => {
  const commandes = [{ commande: commande('c2', 2), lignes: [ligne('l2', 'c2', 2)] }]
  const { aPlacer } = lirePlan(commandes, [palette], [])

  it('RG-10 : un article sans place est en trop, sauf s’il a été retiré à la main', () => {
    const { enTrop, retirees } = classerAPlacer(aPlacer, [
      { ligneCommandeId: 'l2', numeroUnite: 2 },
    ])
    expect(enTrop.map((u) => u.id)).toEqual(['l2-1'])
    expect(retirees.map((u) => u.id)).toEqual(['l2-2'])
  })

  it('RG-10 : ignore une unité retirée qui n’est plus à placer (remise, ou ligne reportée)', () => {
    const { enTrop, retirees } = classerAPlacer(aPlacer, [
      { ligneCommandeId: 'l9', numeroUnite: 1 },
    ])
    expect(enTrop).toHaveLength(2)
    expect(retirees).toEqual([])
  })

  it('RG-10 : un retrait ajoute les articles aux retirés, sans doublon', () => {
    expect(retireesApres(['l2-1'], { retires: ['l2-1', 'l2-2'] })).toEqual(['l2-1', 'l2-2'])
  })

  it('RG-10 : un article retiré qui ne trouve plus de place en le remettant devient en trop', () => {
    expect(retireesApres(['l2-1', 'l2-2'], { sansPlace: ['l2-1'] })).toEqual(['l2-2'])
  })
})
