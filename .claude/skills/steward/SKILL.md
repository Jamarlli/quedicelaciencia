---
name: steward
user-invocable: false
disable-model-invocation: true
---

# Cuidar un PR de paper-jev

- Comprobaciones que cuentan: `npm test`, `npm run typecheck` (las corre el CI en cada PR) y, si el cambio se ve en la web, la skill `verify` con su `resultado.json` en verde.
- El despliegue sale solo al fusionar en `main` (workflow Deploy), que además pasa los tests de navegador contra producción. Si fallan allí, se mira el log antes de tocar nada.
- Fallo intermitente: los tests que llaman a APIs reales (Europe PMC, OpenAlex) pueden fallar por la red o por el cupo. Se relanza una vez; si repite, es un fallo de verdad.
- Se integra con squash merge. Los comentarios de diseño, de textos o de gusto se le dejan a Javier.
