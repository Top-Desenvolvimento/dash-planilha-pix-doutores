name: Recarregar histórico PIX 2026

on:
  workflow_dispatch:

permissions:
  contents: write

concurrency:
  group: atualizar-dashboard-pix-doutores
  cancel-in-progress: false

jobs:
  recarregar:
    runs-on: ubuntu-latest

    steps:
      - name: Baixar repositório
        uses: actions/checkout@v4
        with:
          fetch-depth: 1

      - name: Configurar Python
        uses: actions/setup-python@v5
        with:
          python-version: "3.12"

      - name: Instalar dependências
        run: |
          python -m pip install --upgrade pip
          pip install -r requirements.txt cryptography
          python -m playwright install --with-deps chromium

      - name: Abrir o cofre dos dados
        env:
          PIX_FRASE: ${{ secrets.PIX_FRASE }}
        run: python cofre.py abrir

      - name: Recarregar histórico de 2026
        env:
          CLINICA_USUARIO: ${{ secrets.CLINICA_USUARIO }}
          CLINICA_SENHA: ${{ secrets.CLINICA_SENHA }}
          SUPABASE_URL: ${{ secrets.SUPABASE_URL }}
          SUPABASE_SERVICE_ROLE_KEY: ${{ secrets.SUPABASE_SERVICE_ROLE_KEY }}
          SUPABASE_ANON_KEY: ${{ secrets.SUPABASE_ANON_KEY }}
        run: python recarregar_historico_2026.py

      - name: Fechar o cofre (grava os dados cifrados)
        env:
          PIX_FRASE: ${{ secrets.PIX_FRASE }}
        run: |
          git config user.name "github-actions[bot]"
          git config user.email "github-actions[bot]@users.noreply.github.com"
          python cofre.py fechar
