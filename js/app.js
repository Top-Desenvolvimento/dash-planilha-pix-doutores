let dashboardData = null;
let currentUser = null;
let currentUserIsAdmin = false;

function byId(id) { return document.getElementById(id); }

function toNumber(valor, fallback = 0) {
  const n = Number(valor);
  return Number.isFinite(n) ? n : fallback;
}

function formatarMoeda(valor) {
  return toNumber(valor, 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function escapeHtml(valor) {
  return String(valor ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function formatarCompetenciaLabel(competencia) {
  const mapa = { "01":"Jan","02":"Fev","03":"Mar","04":"Abr","05":"Mai","06":"Jun",
                  "07":"Jul","08":"Ago","09":"Set","10":"Out","11":"Nov","12":"Dez" };
  const [ano, mes] = String(competencia || "").split("-");
  return `${mapa[mes] || mes}/${ano || ""}`;
}

function normalizarNome(nome) {
  const base = String(nome || "")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^\w\s]/g, " ").replace(/\s+/g, " ").trim();
  const aliases = {
    "cir dionathan paim pohlmann": "dionathan pohlmann",
    "cir dionathan pohlmann": "dionathan pohlmann",
    "dionathan paim pohlmann": "dionathan pohlmann",
    "dionathan pohlmann": "dionathan pohlmann",
    "dra andriele da silva": "adriele da silva",
    "dra adriele da silva": "adriele da silva",
    "andriele da silva": "adriele da silva",
    "adriele da silva": "adriele da silva"
  };
  return aliases[base] || base;
}

function obterNomeResponsavelAtual(user) {
  const meta = user?.user_metadata || {};
  const nome = meta.nome || meta.name || meta.full_name || meta.display_name || "";
  if (String(nome).trim()) return String(nome).trim();
  const email = user?.email || "";
  if (email.includes("@")) return email.split("@")[0];
  return "Não informado";
}

function isUuid(valor) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(valor || "").trim());
}

function calcularCreditoInicialDoMes(creditoBase, saldoSupabase = null, saldoOriginal = null) {
  const base = toNumber(creditoBase, 0);
  if (saldoSupabase) {
    const creditoInicialSalvo = saldoSupabase.credito_inicial;
    if (creditoInicialSalvo !== null && creditoInicialSalvo !== undefined && String(creditoInicialSalvo) !== "") {
      const valorSalvo = toNumber(creditoInicialSalvo, 0);
      if (valorSalvo < 0 && base > 0) return Number((base + valorSalvo).toFixed(2));
      return Number(valorSalvo.toFixed(2));
    }
    const ajusteManual = toNumber(saldoSupabase.ajuste_manual, 0);
    if (ajusteManual !== 0) return Number((base + ajusteManual).toFixed(2));
  }
  if (saldoOriginal && saldoOriginal.credito_inicial !== undefined && saldoOriginal.credito_inicial !== null) {
    return Number(toNumber(saldoOriginal.credito_inicial, base).toFixed(2));
  }
  return Number(base.toFixed(2));
}

function calcularSaldoFinalDoMes(creditoInicial, utilizado) {
  return Number((toNumber(creditoInicial, 0) - toNumber(utilizado, 0)).toFixed(2));
}

function mostrarMensagemAuth(texto, erro = false) {
  const el = byId("authMessage");
  if (!el) return;
  el.textContent = texto || "";
  el.className = erro ? "auth-message error" : "auth-message";
}

function mostrarMensagemAdmin(texto, erro = false) {
  const el = byId("adminMessage");
  if (!el) return;
  el.textContent = texto || "";
  el.className = erro ? "auth-message error" : "auth-message";
}

function mostrarTelaLogin() {
  byId("authScreen")?.classList.remove("hidden");
  byId("appRoot")?.classList.add("hidden");
}

function mostrarApp() {
  byId("authScreen")?.classList.add("hidden");
  byId("appRoot")?.classList.remove("hidden");
}

function mostrarDashboard() {
  byId("dashboardView")?.classList.remove("hidden");
  byId("adminView")?.classList.add("hidden");
  byId("filtrosSidebar")?.classList.remove("hidden");
  if (dashboardData) {
    preencherFiltroMes();
    preencherFiltroCidade();
    preencherFiltroDoutor();
    atualizarPainelInicioBonito();
  }
}

function mostrarAdmin() {
  if (!currentUserIsAdmin) return;
  byId("dashboardView")?.classList.add("hidden");
  byId("adminView")?.classList.remove("hidden");
  byId("filtrosSidebar")?.classList.add("hidden");
  if (dashboardData) {
    garantirFiltroMesAdmin();
    const adminMes = byId("filtroMesAdmin");
    if (adminMes) adminMes.value = getCompetenciaAtual();
  }
}

function getBaseAppUrl() {
  const { origin, pathname } = window.location;
  if (pathname.endsWith("/reset.html")) return `${origin}${pathname.replace(/reset\.html$/, "")}`;
  if (pathname.endsWith("/index.html")) return `${origin}${pathname.replace(/index\.html$/, "")}`;
  return `${origin}${pathname.endsWith("/") ? pathname : `${pathname}/`}`;
}

function validarSupabasePronto() {
  if (!window.supabaseClient) throw new Error("Supabase não configurado. Verifique js/supabase-config.js.");
  return window.supabaseClient;
}

async function validarUsuarioAutorizado() {
  const client = validarSupabasePronto();
  const { data, error } = await client.rpc("usuario_esta_autorizado");
  if (error) throw error;
  return data === true;
}

async function validarUsuarioAdmin() {
  const client = validarSupabasePronto();
  const { data, error } = await client.rpc("usuario_eh_admin");
  if (error) throw error;
  return data === true;
}

async function emailPodeCadastrar(email) {
  const client = validarSupabasePronto();
  const { data, error } = await client.rpc("email_pode_cadastrar", { p_email: email });
  if (error) throw error;
  return data === true;
}

async function loginSupabase(email, password) {
  const client = validarSupabasePronto();
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw error;
  const autorizado = await validarUsuarioAutorizado();
  if (!autorizado) {
    await client.auth.signOut();
    throw new Error("Seu usuário não está autorizado para acessar esta dashboard.");
  }
}

async function criarAcessoSupabase(email, password) {
  const permitido = await emailPodeCadastrar(email);
  if (!permitido) throw new Error("Este e-mail não está autorizado para criar acesso.");
  const client = validarSupabasePronto();
  const redirectTo = getBaseAppUrl();
  const { error } = await client.auth.signUp({ email, password, options: { emailRedirectTo: redirectTo } });
  if (error) throw error;
}

async function logoutSupabase() {
  const client = validarSupabasePronto();
  await client.auth.signOut();
}

async function enviarRecuperacaoSenha(email) {
  const client = validarSupabasePronto();
  const redirectTo = `${getBaseAppUrl()}reset.html`;
  const { error } = await client.auth.resetPasswordForEmail(email, { redirectTo });
  if (error) throw error;
}

function preencherBadgeUsuario() {
  const badge = byId("badgeUsuario");
  if (badge) badge.textContent = currentUser?.email || "Usuário";
}

function getCompetenciaAtual() {
  return byId("filtroMes")?.value || dashboardData?.competencia_padrao || "2026-01";
}

function getCidadeAtual() { return byId("filtroCidade")?.value || ""; }
function getDoutorAtual()  { return byId("filtroDoutor")?.value  || ""; }

function getRegistrosCompetencia(competencia) {
  if (dashboardData?.registros_por_competencia?.[competencia]) {
    return [...dashboardData.registros_por_competencia[competencia]];
  }
  const registros = Array.isArray(dashboardData?.registros) ? dashboardData.registros : [];
  return registros.filter(item => String(item.competencia || "") === competencia);
}

function getSaldosCompetencia(competencia) {
  const saldos = dashboardData?.saldos_por_competencia?.[competencia];
  return Array.isArray(saldos) ? [...saldos] : [];
}

function obterDoutoresFallbackDoDashboard() {
  const mapa = new Map();
  const meses = dashboardData?.meses_disponiveis || [];
  for (const competencia of meses) {
    const saldos = dashboardData?.saldos_por_competencia?.[competencia] || [];
    for (const item of saldos) {
      const chave = normalizarNome(item.doutor || "");
      if (!chave) continue;
      if (!mapa.has(chave)) {
        mapa.set(chave, {
          id: item.doutor_id || chave,
          nome: item.doutor || "",
          nome_normalizado: chave,
          credito: toNumber(item.credito_inicial, 0),
          pix_key: item.pix_key || "",
          ativo: true,
          updated_by_email: item.updated_by_email || null,
          updated_by_nome: item.updated_by_nome || null,
          updated_at: null
        });
      }
    }
  }
  return Array.from(mapa.values()).sort((a, b) => String(a.nome || "").localeCompare(String(b.nome || ""), "pt-BR"));
}

function obterSaldosFallbackDaCompetencia(competencia) {
  const saldos = dashboardData?.saldos_por_competencia?.[competencia] || [];
  const mapa = {};
  for (const item of saldos) {
    const chave = normalizarNome(item.doutor || "");
    if (!chave) continue;
    mapa[chave] = item;
  }
  return mapa;
}

function somarUtilizadoPorNomeNosRegistros(competencia) {
  const registros = getRegistrosCompetencia(competencia);
  const mapa = {};
  for (const item of registros) {
    const nome = normalizarNome(
      item.doutor_final || item.doutor || item.nome_doutor ||
      item.responsavel_fiscal || item.responsavel_fiscal_lido || ""
    );
    if (!nome) continue;
    const valor = toNumber(item.valor, 0);
    mapa[nome] = Number(((mapa[nome] || 0) + valor).toFixed(2));
  }
  return mapa;
}

async function garantirDoutorNoSupabase(idOriginal, payloadBase) {
  const client = validarSupabasePronto();
  if (isUuid(idOriginal)) return idOriginal;
  const { data: existente, error: errorBusca } = await client
    .from("doutores_config").select("id, nome, nome_normalizado")
    .eq("nome_normalizado", payloadBase.nome_normalizado).maybeSingle();
  if (errorBusca) throw errorBusca;
  if (existente?.id) return existente.id;
  const { data: novo, error: errorInsert } = await client
    .from("doutores_config").insert(payloadBase).select("id").single();
  if (errorInsert) throw errorInsert;
  return novo.id;
}

async function sincronizarSaldosAdminNoDashboard() {
  if (!dashboardData) return;
  try {
    const client = validarSupabasePronto();
    const { data: doutoresSupabase, error: errorDoutores } = await client
      .from("doutores_config")
      .select("id, nome, nome_normalizado, credito, pix_key, ativo, updated_by_email, updated_by_nome, updated_at")
      .order("nome", { ascending: true });
    if (errorDoutores) { console.warn("Não foi possível carregar doutores da ADM.", errorDoutores); return; }

    const meses = dashboardData?.meses_disponiveis || [];
    if (!meses.length) return;

    const { data: saldosSupabase, error: errorSaldos } = await client
      .from("doutores_saldos_mensais").select("*").in("competencia", meses);
    if (errorSaldos) { console.warn("Não foi possível carregar saldos da ADM.", errorSaldos); return; }

    const fallbackDoutores = obterDoutoresFallbackDoDashboard();
    const todosPorNome = new Map();

    for (const item of fallbackDoutores) {
      const chave = normalizarNome(item.nome || item.nome_normalizado || "");
      if (!chave) continue;
      todosPorNome.set(chave, {
        id: item.id, nome: item.nome, nome_normalizado: chave,
        credito: toNumber(item.credito, 0), pix_key: item.pix_key || "",
        ativo: item.ativo !== false,
        updated_by_email: item.updated_by_email || null,
        updated_by_nome: item.updated_by_nome || null,
        updated_at: null, origem: "dashboard"
      });
    }

    for (const item of doutoresSupabase || []) {
      const chave = normalizarNome(item.nome || item.nome_normalizado || "");
      if (!chave) continue;
      const existente = todosPorNome.get(chave) || {};
      todosPorNome.set(chave, {
        id: item.id || existente.id || chave,
        nome: item.nome || existente.nome || "",
        nome_normalizado: chave,
        credito: toNumber(item.credito ?? existente.credito, 0),
        pix_key: item.pix_key || existente.pix_key || "",
        ativo: item.ativo !== false,
        updated_by_email: item.updated_by_email || existente.updated_by_email || null,
        updated_by_nome: item.updated_by_nome || existente.updated_by_nome || null,
        updated_at: item.updated_at || null,
        origem: "supabase"
      });
    }

    const saldosPorMesEId = {};
    for (const item of saldosSupabase || []) {
      const comp = item.competencia;
      if (!saldosPorMesEId[comp]) saldosPorMesEId[comp] = {};
      saldosPorMesEId[comp][item.doutor_id] = item;
    }

    for (const competencia of meses) {
      const fallbackSaldos = obterSaldosFallbackDaCompetencia(competencia);
      const utilizadoPorNome = somarUtilizadoPorNomeNosRegistros(competencia);
      const baseMes = [];

      for (const doutor of todosPorNome.values()) {
        if (doutor.ativo === false) continue;
        const chaveNome = normalizarNome(doutor.nome || "");
        const original = fallbackSaldos[chaveNome] || null;
        const saldoSupabase = isUuid(doutor.id) ? (saldosPorMesEId[competencia]?.[doutor.id] || null) : null;
        const creditoBase = toNumber(doutor.credito, 0);
        const creditoInicial = calcularCreditoInicialDoMes(creditoBase, saldoSupabase, original);
        const utilizadoRegistros = toNumber(utilizadoPorNome[chaveNome], 0);
        const utilizadoFallback = toNumber(original?.utilizado, 0);
        const utilizadoSupabase = toNumber(saldoSupabase?.utilizado, 0);
        const utilizado = utilizadoRegistros > 0 ? utilizadoRegistros : (utilizadoFallback > 0 ? utilizadoFallback : utilizadoSupabase);
        const creditoFinal = calcularSaldoFinalDoMes(creditoInicial, utilizado);

        baseMes.push({
          doutor_id: doutor.id, doutor: doutor.nome,
          credito_inicial: creditoInicial, utilizado, credito_disponivel: creditoFinal,
          credito_final: creditoFinal, pix_key: doutor.pix_key || original?.pix_key || "",
          updated_by_email: saldoSupabase?.updated_by_email || doutor.updated_by_email || null,
          updated_by_nome: saldoSupabase?.updated_by_nome || doutor.updated_by_nome || null
        });
      }

      dashboardData.saldos_por_competencia[competencia] = baseMes.sort((a, b) =>
        String(a.doutor || "").localeCompare(String(b.doutor || ""), "pt-BR")
      );
    }
  } catch (err) {
    console.error("Erro ao sincronizar saldos da ADM no dashboard:", err);
  }
}

function preencherFiltroMes() {
  const filtroMes = byId("filtroMes");
  if (!filtroMes) return;
  const meses = dashboardData?.meses_disponiveis || [];
  const competenciaPadrao = dashboardData?.competencia_padrao || "";
  filtroMes.innerHTML = meses
    .map(item => `<option value="${escapeHtml(item)}">${escapeHtml(formatarCompetenciaLabel(item))}</option>`)
    .join("");
  if (competenciaPadrao && meses.includes(competenciaPadrao)) filtroMes.value = competenciaPadrao;
  else if (meses.length) filtroMes.value = meses[0];
}

function preencherFiltroCidade() {
  const filtroCidade = byId("filtroCidade");
  if (!filtroCidade) return;
  const cidadeSelecionada = filtroCidade.value;
  const competencia = getCompetenciaAtual();
  const registros = getRegistrosCompetencia(competencia);
  const cidades = [...new Set(registros.map(item => item.unidade).filter(Boolean))].sort();
  filtroCidade.innerHTML =
    `<option value="">Todas</option>` +
    cidades.map(item => `<option value="${escapeHtml(item)}">${escapeHtml(item)}</option>`).join("");
  if (cidades.includes(cidadeSelecionada)) filtroCidade.value = cidadeSelecionada;
}

function preencherFiltroDoutor() {
  const filtroDoutor = byId("filtroDoutor");
  if (!filtroDoutor) return;
  const doutorSelecionado = filtroDoutor.value;
  const competencia = getCompetenciaAtual();
  const registros = getRegistrosCompetencia(competencia);
  const saldos = getSaldosCompetencia(competencia);
  const nomesRegistros = registros.map(item => item.doutor_final).filter(Boolean);
  const nomesSaldos = saldos.map(item => item.doutor).filter(Boolean);
  const doutores = [...new Set([...nomesRegistros, ...nomesSaldos])].sort((a, b) => a.localeCompare(b, "pt-BR"));
  filtroDoutor.innerHTML =
    `<option value="">Todos</option>` +
    doutores.map(item => `<option value="${escapeHtml(item)}">${escapeHtml(item)}</option>`).join("");
  if (doutores.includes(doutorSelecionado)) filtroDoutor.value = doutorSelecionado;
}

function getRegistrosFiltrados() {
  const competencia = getCompetenciaAtual();
  const cidade = getCidadeAtual();
  const doutor = getDoutorAtual();
  let registros = getRegistrosCompetencia(competencia);
  if (cidade) registros = registros.filter(item => String(item.unidade || "") === cidade);
  if (doutor) registros = registros.filter(item => String(item.doutor_final || "") === doutor);
  return registros;
}

function getSaldosFiltrados() {
  const competencia = getCompetenciaAtual();
  const doutor = getDoutorAtual();
  let saldos = getSaldosCompetencia(competencia);
  if (doutor) saldos = saldos.filter(item => String(item.doutor || "") === doutor);
  return saldos;
}

function obterPercentual(utilizado, creditoInicial) {
  const credito = toNumber(creditoInicial, 0);
  if (credito <= 0) return 0;
  return (toNumber(utilizado, 0) / credito) * 100;
}

function obterStatus(percentual) {
  if (percentual >= 100) return { classe: "status-red",    texto: "Bloqueado",  dot: "dot-red",    tipo: "bloqueado" };
  if (percentual >= 50)  return { classe: "status-yellow", texto: "Atenção",    dot: "dot-yellow", tipo: "atencao"   };
  return                        { classe: "status-green",  texto: "Controlado", dot: "dot-green",  tipo: "controlado" };
}

function montarResumoDoutores(saldos) {
  return saldos.map(item => {
    const creditoInicial = toNumber(item.credito_inicial, 0);
    const utilizado = toNumber(item.utilizado, 0);
    const creditoDisponivel = toNumber(item.credito_disponivel ?? item.credito_final, 0);
    const percentual = obterPercentual(utilizado, creditoInicial);
    const status = obterStatus(percentual);
    return { doutor_id: item.doutor_id, doutor: item.doutor, creditoInicial, utilizado, creditoDisponivel, percentual, status };
  }).sort((a, b) => a.doutor.localeCompare(b.doutor, "pt-BR"));
}

function renderCards(registros) {
  const alvo = byId("cardsResumo");
  if (!alvo) return;
  const totalLancamentos = registros.length;
  const totalValor = registros.reduce((acc, item) => acc + toNumber(item.valor, 0), 0);
  const totalDescontado = registros.reduce((acc, item) => acc + toNumber(item.valor_descontado, 0), 0);
  const totalPendente = registros.reduce((acc, item) => acc + toNumber(item.pendente, 0), 0);
  const totalCidades = new Set(registros.map(item => item.unidade).filter(Boolean)).size;
  alvo.innerHTML = `
    <div class="stat-card"><div class="stat-title">Lançamentos</div><div class="stat-value">${totalLancamentos}</div></div>
    <div class="stat-card"><div class="stat-title">Valor total</div><div class="stat-value">${formatarMoeda(totalValor)}</div></div>
    <div class="stat-card ok"><div class="stat-title">Descontado do crédito</div><div class="stat-value">${formatarMoeda(totalDescontado)}</div></div>
    <div class="stat-card ${totalPendente > 0 ? "warn" : ""}"><div class="stat-title">Pendente</div><div class="stat-value">${formatarMoeda(totalPendente)}</div></div>
    <div class="stat-card"><div class="stat-title">Cidades</div><div class="stat-value">${totalCidades}</div></div>
  `;
}

function renderTabelaPixMes(registros) {
  const tbody = byId("tabelaPixMes");
  if (!tbody) return;
  if (!registros.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="empty-state">Sem dados</td></tr>`;
    return;
  }
  tbody.innerHTML = registros
    .slice().sort((a, b) => String(b.data || "").localeCompare(String(a.data || "")))
    .map(item => `
      <tr>
        <td class="num">${escapeHtml(item.data)}</td>
        <td><span class="chip">${escapeHtml(item.unidade)}</span></td>
        <td>${item.doutor_final ? escapeHtml(item.doutor_final) : '<span class="muted">Sem responsável fiscal</span>'}</td>
        <td>${escapeHtml(item.paciente)}</td>
        <td class="num">${formatarMoeda(item.valor)}</td>
        <td class="num">${formatarMoeda(item.valor_descontado)}</td>
        <td class="num"><span class="valor-pend ${toNumber(item.pendente, 0) > 0 ? "warn" : "ok"}">${formatarMoeda(item.pendente)}</span></td>
      </tr>
    `).join("");
}

// ─── PAINEL DE QUADRANTES ───
let cidadesAtuaisCache = {};
let cidadesAtuaisCompetencia = "";

let grupoStatusAtual = "";

function garantirPainelStatusInicio() {
  const dashboardView = byId("dashboardView");
  if (!dashboardView) return null;
  let painel = byId("painelStatusDoutores");
  if (painel) return painel;

  painel = document.createElement("section");
  painel.id = "painelStatusDoutores";
  painel.className = "panel";
  painel.innerHTML = `
    <datalist id="listaCidadesAtuais"></datalist>
    <div class="panel-head panel-head-row">
      <div>
        <h3>Crédito dos doutores</h3>
        <p>Quanto cada doutor já usou do crédito no mês</p>
      </div>
      <div class="seg" id="abasStatus" role="tablist"></div>
    </div>
    <div class="doctor-card-grid" id="cardsStatus"></div>
  `;
  painel.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-grupo]");
    if (!b) return;
    grupoStatusAtual = b.dataset.grupo;
    renderizarCardsStatusInicio(getSaldosFiltrados());
  });

  const secaoPixMes = byId("secaoPixMes");
  if (secaoPixMes) dashboardView.insertBefore(painel, secaoPixMes);
  else dashboardView.appendChild(painel);
  return painel;
}

function preencherListaCidadesAtuais() {
  const lista = byId("listaCidadesAtuais");
  if (!lista || !dashboardData) return;
  const registros = getRegistrosCompetencia(getCompetenciaAtual());
  const cidades = [...new Set(registros.map(r => r.unidade).filter(Boolean))].sort();
  lista.innerHTML = cidades.map(cidade => `<option value="${escapeHtml(cidade)}"></option>`).join("");
}

async function carregarCidadesAtuais(competencia) {
  try {
    if (!competencia || cidadesAtuaisCompetencia === competencia) return;
    const client = validarSupabasePronto();
    const { data, error } = await client.from("doutores_cidade_atual").select("*").eq("competencia", competencia);
    if (error) throw error;
    cidadesAtuaisCache = {};
    for (const item of data || []) {
      cidadesAtuaisCache[item.doutor_nome_normalizado] = item.cidade_atual || "";
    }
    cidadesAtuaisCompetencia = competencia;
  } catch (err) {
    console.warn("Não foi possível carregar cidades atuais:", err);
  }
}

async function salvarCidadeAtualDoutor(doutorNome, cidadeAtual) {
  try {
    const competencia = getCompetenciaAtual();
    const chave = normalizarNome(doutorNome);
    const client = validarSupabasePronto();
    const { data: userData } = await client.auth.getUser();
    const email = userData?.user?.email || null;
    cidadesAtuaisCache[chave] = cidadeAtual;
    const { error } = await client.from("doutores_cidade_atual").upsert({
      competencia, doutor_nome_normalizado: chave, doutor_nome: doutorNome,
      cidade_atual: cidadeAtual || null, updated_by_email: email,
      updated_at: new Date().toISOString()
    }, { onConflict: "competencia,doutor_nome_normalizado" });
    if (error) throw error;
  } catch (err) {
    console.error("Erro ao salvar cidade atual:", err);
    alert("Não foi possível salvar a cidade atual.");
  }
}

function obterPixKeyDoDoutor(nomeDoutor) {
  const competencia = getCompetenciaAtual();
  const saldos = getSaldosCompetencia(competencia);
  const chave = normalizarNome(nomeDoutor);
  const item = saldos.find(s => normalizarNome(s.doutor) === chave);
  return item?.pix_key || "";
}

function montarCardDoutorStatus(item) {
  const tipo = item.status.tipo;
  const saldoClasse = item.creditoDisponivel < 0 ? "negative" : "";
  const chave = normalizarNome(item.doutor);
  const cidadeAtual = cidadesAtuaisCache[chave] || "";
  const pixKey = obterPixKeyDoDoutor(item.doutor);
  const largura = Math.max(0, Math.min(100, item.percentual));
  const semCredito = item.creditoInicial <= 0;

  return `
    <article class="doctor-status-card ${tipo}">
      <div class="doctor-card-top">
        <div class="doctor-card-name">${escapeHtml(item.doutor)}</div>
        <span class="doctor-card-status ${tipo}">${item.status.texto}</span>
      </div>

      <div class="uso">
        <div class="uso-linha">
          <span>${semCredito ? "Sem crédito no mês" : `${item.percentual.toFixed(0)}% utilizado`}</span>
          <span class="uso-valor">${formatarMoeda(item.utilizado)} de ${formatarMoeda(item.creditoInicial)}</span>
        </div>
        <div class="uso-barra"><i style="width:${largura}%"></i></div>
      </div>

      <div class="doctor-card-values">
        <div class="doctor-card-metric">
          <small>Saldo</small>
          <strong class="${saldoClasse}">${formatarMoeda(item.creditoDisponivel)}</strong>
        </div>
        <div class="doctor-card-metric">
          <small>Chave PIX</small>
          <strong class="pix" title="${escapeHtml(pixKey)}">${pixKey ? escapeHtml(pixKey) : "Não informada"}</strong>
        </div>
      </div>

      <label class="doctor-city-box">
        <span>Cidade usando a chave PIX</span>
        <input
          class="doctor-city-input"
          list="listaCidadesAtuais"
          value="${escapeHtml(cidadeAtual)}"
          placeholder="Digite ou escolha a cidade"
          onchange="salvarCidadeAtualDoutor('${escapeHtml(item.doutor)}', this.value)"
        />
      </label>
    </article>
  `;
}

function renderizarCardsStatusInicio(saldos) {
  garantirPainelStatusInicio();
  preencherListaCidadesAtuais();

  const todos = montarResumoDoutores(saldos);
  const grupos = {
    bloqueado:  { nome: "Bloqueados",  dica: "100% ou mais",  itens: todos.filter(i => i.percentual >= 100) },
    atencao:    { nome: "Em atenção",  dica: "de 50% a 99%",  itens: todos.filter(i => i.percentual >= 50 && i.percentual < 100) },
    controlado: { nome: "Controlados", dica: "abaixo de 50%", itens: todos.filter(i => i.percentual < 50) },
  };
  const compAtual = getCompetenciaAtual();
  if (renderizarCardsStatusInicio.ultimaComp !== compAtual) { grupoStatusAtual = ""; renderizarCardsStatusInicio.ultimaComp = compAtual; }
  if (!grupos[grupoStatusAtual]) {
    grupoStatusAtual = grupos.bloqueado.itens.length ? "bloqueado" : grupos.atencao.itens.length ? "atencao" : "controlado";
  }

  const abas = byId("abasStatus");
  if (abas) {
    abas.innerHTML = Object.entries(grupos).map(([k, g]) => `
      <button type="button" class="seg-btn ${k}${k === grupoStatusAtual ? " ativo" : ""}" data-grupo="${k}" title="${g.dica}" aria-pressed="${k === grupoStatusAtual}">
        <span class="seg-dot"></span>${g.nome}<b>${g.itens.length}</b>
      </button>`).join("");
  }

  const alvo = byId("cardsStatus");
  const g = grupos[grupoStatusAtual];
  if (alvo) {
    const ordenados = g.itens.slice().sort((a, b) => b.percentual - a.percentual || a.doutor.localeCompare(b.doutor, "pt-BR"));
    alvo.innerHTML = ordenados.length
      ? ordenados.map(montarCardDoutorStatus).join("")
      : `<div class="empty-status-card">Nenhum doutor ${g.nome.toLowerCase()} neste mês.</div>`;
  }
}

async function atualizarPainelInicioBonito() {
  if (!dashboardData) return;
  const competencia = getCompetenciaAtual();
  if (byId("badgeCompetencia")) byId("badgeCompetencia").textContent = formatarCompetenciaLabel(competencia);
  await carregarCidadesAtuais(competencia);
  renderCards(getRegistrosFiltrados());
  renderizarCardsStatusInicio(getSaldosFiltrados());
  renderTabelaPixMes(getRegistrosFiltrados());
}

async function atualizarDashboard() {
  if (!dashboardData) return;
  preencherFiltroCidade();
  preencherFiltroDoutor();
  await atualizarPainelInicioBonito();
}

function exportarCSV() {
  const competencia = getCompetenciaAtual();
  const registros = getRegistrosFiltrados();
  if (!registros.length) { alert("Não há dados para exportar."); return; }
  const headers = ["competencia","data","cidade","responsavel_fiscal","doutor_final","paciente","valor","valor_descontado","pendente"];
  const rows = registros.map(item => [
    item.competencia ?? "", item.data ?? "", item.unidade ?? "",
    item.responsavel_fiscal_lido ?? "", item.doutor_final ?? "",
    item.paciente ?? "", item.valor ?? 0, item.valor_descontado ?? 0, item.pendente ?? 0
  ]);
  const csv = [headers, ...rows]
    .map(row => row.map(value => `"${String(value).replace(/"/g, '""')}"`).join(";"))
    .join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = `pix_doutores_${competencia}.csv`; link.click();
  URL.revokeObjectURL(url);
}

// ─── DADOS PROTEGIDOS ───
// Os dados ficam cifrados no GitHub (ramo "cofre"). A chave só é entregue pelo porteiro (Cloudflare)
// para quem está logado E na internet de uma clínica liberada (ou é da gerência).
const PORTEIRO_URL = "https://pix-porteiro.topesteticabucal-gerencia2.workers.dev";
const COFRE_URL = "https://raw.githubusercontent.com/Top-Desenvolvimento/dash-planilha-pix-doutores/cofre/dashboard.json.gz.enc";

async function tokenSessao() {
  const client = validarSupabasePronto();
  const { data } = await client.auth.getSession();
  const token = data?.session?.access_token;
  if (!token) throw new Error("Sessão expirada. Entre novamente.");
  return token;
}
window.tokenSessaoPix = tokenSessao;
window.PORTEIRO_URL = PORTEIRO_URL;

function erroPorteiro(j, status) {
  const e = new Error(
    j?.erro === "local" ? "Acesso permitido só na internet das unidades."
    : j?.erro === "ferias" ? `Painel em férias até ${String(j.fim || "").split("-").reverse().join("/")}.`
    : j?.erro === "login" ? "Sessão expirada. Entre novamente."
    : `Não foi possível liberar os dados (${status}).`
  );
  e.porteiro = j || {};
  return e;
}

async function carregarDadosProtegidos() {
  const token = await tokenSessao();
  const r = await fetch(PORTEIRO_URL + "/chave", { method: "POST", headers: { Authorization: "Bearer " + token } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.chave) throw erroPorteiro(j, r.status);
  const bruta = Uint8Array.from(atob(j.chave), (c) => c.charCodeAt(0));
  const chave = await crypto.subtle.importKey("raw", bruta, "AES-GCM", false, ["decrypt"]);
  const resp = await fetch(COFRE_URL + "?v=" + Date.now(), { cache: "no-store" });
  if (!resp.ok) throw new Error(`Dados não encontrados (${resp.status}).`);
  const cifrado = new Uint8Array(await resp.arrayBuffer());
  const gz = await crypto.subtle.decrypt({ name: "AES-GCM", iv: cifrado.slice(0, 12) }, chave, cifrado.slice(12));
  const texto = await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"))).text();
  return JSON.parse(texto);
}

async function carregarDashboardInterno() {
  dashboardData = await carregarDadosProtegidos();
  if (!dashboardData || typeof dashboardData !== "object") throw new Error("dashboard_data.json inválido.");

  if (byId("tituloDashboard")) byId("tituloDashboard").textContent = dashboardData.titulo_dashboard || "PIX Doutores";
  if (byId("subtituloDashboard")) byId("subtituloDashboard").textContent = "Lista mensal de PIX Doutores com alertas de limite";
  if (byId("badgeArquivo")) {
    byId("badgeArquivo").textContent = dashboardData?.arquivo_origem ? `Base: ${dashboardData.arquivo_origem}` : "Base não informada";
  }
  if (byId("badgeAtualizado")) {
    byId("badgeAtualizado").textContent = dashboardData?.gerado_em
      ? `Última atualização: ${dashboardData.gerado_em}`
      : "Última atualização: -";
  }

  preencherBadgeUsuario();
  preencherFiltroMes();
  preencherFiltroCidade();
  preencherFiltroDoutor();

  await sincronizarSaldosAdminNoDashboard();
  await atualizarDashboard();
}

// ─── ADM ───
function garantirFiltroMesAdmin() {
  const adminView = byId("adminView");
  if (!adminView || byId("filtroMesAdminBox")) return;
  const box = document.createElement("div");
  box.id = "filtroMesAdminBox";
  box.className = "admin-extra-filter";
  box.innerHTML = `
    <label>Mês da edição / histórico das observações</label>
    <select id="filtroMesAdmin"></select>
  `;
  adminView.insertBefore(box, adminView.firstElementChild.nextSibling);
  const select = byId("filtroMesAdmin");
  const meses = dashboardData?.meses_disponiveis || [];
  select.innerHTML = meses
    .map(mes => `<option value="${escapeHtml(mes)}">${escapeHtml(formatarCompetenciaLabel(mes))}</option>`)
    .join("");
  select.value = getCompetenciaAtual();
  select.addEventListener("change", async () => {
    const filtroMes = byId("filtroMes");
    if (filtroMes) filtroMes.value = select.value;
    cidadesAtuaisCompetencia = "";
    preencherFiltroCidade();
    preencherFiltroDoutor();
    await sincronizarSaldosAdminNoDashboard();
    await carregarDoutoresAdmin();
  });
}

async function carregarDoutoresAdmin() {
  const tbody = byId("tabelaAdminDoutores");
  if (!tbody) return;
  tbody.innerHTML = `<tr><td colspan="11" class="empty-state">Carregando...</td></tr>`;
  const competencia = getCompetenciaAtual();
  const client = validarSupabasePronto();

  try {
    const { data: doutoresSupabase } = await client
      .from("doutores_config")
      .select("id, nome, nome_normalizado, credito, pix_key, ativo, updated_by_email, updated_by_nome, updated_at")
      .order("nome", { ascending: true });

    const { data: saldosSupabase } = await client
      .from("doutores_saldos_mensais").select("*").eq("competencia", competencia);

    const fallbackDoutores = obterDoutoresFallbackDoDashboard();
    const fallbackSaldos = obterSaldosFallbackDaCompetencia(competencia);
    const utilizadoPorNome = somarUtilizadoPorNomeNosRegistros(competencia);
    const todosPorNome = new Map();

    for (const item of fallbackDoutores) {
      const chave = normalizarNome(item.nome || "");
      if (!chave) continue;
      todosPorNome.set(chave, {
        id: item.id, nome: item.nome, nome_normalizado: chave,
        credito: toNumber(item.credito, 0), pix_key: item.pix_key || "",
        ativo: item.ativo !== false,
        updated_by_email: item.updated_by_email || null,
        updated_by_nome: item.updated_by_nome || null,
        updated_at: null
      });
    }

    for (const item of doutoresSupabase || []) {
      const chave = normalizarNome(item.nome || item.nome_normalizado || "");
      if (!chave) continue;
      const existente = todosPorNome.get(chave) || {};
      todosPorNome.set(chave, {
        id: item.id || existente.id || chave,
        nome: item.nome || existente.nome || "",
        nome_normalizado: chave,
        credito: toNumber(item.credito ?? existente.credito, 0),
        pix_key: item.pix_key || existente.pix_key || "",
        ativo: item.ativo !== false,
        updated_by_email: item.updated_by_email || existente.updated_by_email || null,
        updated_by_nome: item.updated_by_nome || existente.updated_by_nome || null,
        updated_at: item.updated_at || null
      });
    }

    const saldoPorDoutorId = {};
    for (const item of saldosSupabase || []) saldoPorDoutorId[item.doutor_id] = item;

    // ─── Ordenar: ativos primeiro (A-Z), inativos no final (A-Z)
    const doutores = Array.from(todosPorNome.values()).sort((a, b) => {
      if (a.ativo === false && b.ativo !== false) return 1;
      if (a.ativo !== false && b.ativo === false) return -1;
      return String(a.nome || "").localeCompare(String(b.nome || ""), "pt-BR");
    });

    if (!doutores.length) {
      tbody.innerHTML = `<tr><td colspan="11" class="empty-state">Nenhum doutor cadastrado</td></tr>`;
      return;
    }

    tbody.innerHTML = doutores.map(item => {
      const chaveNome = normalizarNome(item.nome || "");
      const saldoOriginal = fallbackSaldos[chaveNome] || {};
      const saldoSupabase = isUuid(item.id) ? (saldoPorDoutorId[item.id] || {}) : {};
      const creditoBase = toNumber(item.credito, 0);
      const creditoInicial = calcularCreditoInicialDoMes(creditoBase, saldoSupabase, saldoOriginal);
      const utilizadoRegistros = toNumber(utilizadoPorNome[chaveNome], 0);
      const utilizadoFallback = toNumber(saldoOriginal?.utilizado, 0);
      const utilizadoSupabase = toNumber(saldoSupabase?.utilizado, 0);
      const utilizado = utilizadoRegistros > 0 ? utilizadoRegistros : (utilizadoFallback > 0 ? utilizadoFallback : utilizadoSupabase);
      const saldoFinal = calcularSaldoFinalDoMes(creditoInicial, utilizado);
      const responsavelUltimo = saldoSupabase.updated_by_nome || saldoSupabase.updated_by_email || item.updated_by_nome || item.updated_by_email || "";

      // Data da inativação
      const isInativo = item.ativo === false;
      const dataAcao = isInativo && item.updated_at
        ? new Date(item.updated_at).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" })
        : "—";

      return `
        <tr class="${isInativo ? "linha-inativo" : ""}">
          <td><input data-id="${item.id}" data-field="nome"          type="text"   value="${escapeHtml(item.nome)}" /></td>
          <td><input data-id="${item.id}" data-field="credito"       type="number" step="0.01" value="${creditoBase}" /></td>
          <td><input data-id="${item.id}" data-field="credito_inicial" type="number" step="0.01" value="${creditoInicial}" /></td>
          <td><input data-id="${item.id}" data-field="utilizado"     type="number" step="0.01" value="${utilizado}" /></td>
          <td><input data-id="${item.id}" data-field="credito_final" type="number" step="0.01" value="${saldoFinal}" /></td>
          <td><input data-id="${item.id}" data-field="pix_key"       type="text"   value="${escapeHtml(item.pix_key || "")}" /></td>
          <td>
            <select data-id="${item.id}" data-field="ativo">
              <option value="true"  ${!isInativo ? "selected" : ""}>Ativo</option>
              <option value="false" ${isInativo  ? "selected" : ""}>Inativo</option>
            </select>
          </td>
          <td><textarea data-id="${item.id}" data-field="observacao" rows="2" class="obs-textarea">${escapeHtml(saldoSupabase.observacao || "")}</textarea></td>
          <td>${escapeHtml(responsavelUltimo)}</td>
          <td>${escapeHtml(dataAcao)}</td>
          <td>
            <button class="btn btn-primary btn-small"    onclick="salvarDoutor('${item.id}')">Salvar</button>
            <button class="btn btn-secondary btn-small"  onclick="removerDoutor('${item.id}')">Excluir</button>
          </td>
        </tr>
      `;
    }).join("");
  } catch (err) {
    console.error("Erro ao carregar doutores:", err);
    tbody.innerHTML = `<tr><td colspan="11" class="empty-state">Erro ao carregar doutores</td></tr>`;
  }
}

async function salvarDoutor(id) {
  try {
    mostrarMensagemAdmin("");
    const competencia = getCompetenciaAtual();
    const client = validarSupabasePronto();
    const nome = document.querySelector(`[data-id="${id}"][data-field="nome"]`)?.value.trim() || "";
    const creditoBase = toNumber(document.querySelector(`[data-id="${id}"][data-field="credito"]`)?.value, 0);
    const creditoInicial = toNumber(document.querySelector(`[data-id="${id}"][data-field="credito_inicial"]`)?.value, 0);
    const utilizado = toNumber(document.querySelector(`[data-id="${id}"][data-field="utilizado"]`)?.value, 0);
    const pixKey = document.querySelector(`[data-id="${id}"][data-field="pix_key"]`)?.value.trim() || "";
    const ativo = document.querySelector(`[data-id="${id}"][data-field="ativo"]`)?.value === "true";
    const observacao = document.querySelector(`[data-id="${id}"][data-field="observacao"]`)?.value?.trim() || null;
    if (!nome) { mostrarMensagemAdmin("Nome é obrigatório.", true); return; }

    const { data: userData } = await client.auth.getUser();
    const userAtual = userData?.user || null;
    const emailAtual = userAtual?.email || null;
    const nomeResponsavel = obterNomeResponsavelAtual(userAtual);

    const payloadDoutor = {
      nome, nome_normalizado: normalizarNome(nome),
      credito: creditoBase, pix_key: pixKey || null, ativo,
      updated_by_email: emailAtual, updated_by_nome: nomeResponsavel
    };

    const doutorIdReal = await garantirDoutorNoSupabase(id, payloadDoutor);
    const { error: errorDoutor } = await client.from("doutores_config").update(payloadDoutor).eq("id", doutorIdReal);
    if (errorDoutor) throw errorDoutor;

    const creditoFinal = calcularSaldoFinalDoMes(creditoInicial, utilizado);
    const ajusteManual = Number((creditoInicial - creditoBase).toFixed(2));

    const { data: saldoExistente, error: errorBuscaSaldo } = await client
      .from("doutores_saldos_mensais").select("*")
      .eq("competencia", competencia).eq("doutor_id", doutorIdReal).maybeSingle();
    if (errorBuscaSaldo) throw errorBuscaSaldo;

    const payloadSaldo = {
      credito_inicial: creditoInicial, utilizado, credito_final: creditoFinal,
      ajuste_manual: ajusteManual, observacao,
      updated_by_email: emailAtual, updated_by_nome: nomeResponsavel
    };

    if (saldoExistente) {
      const { error: errorSaldo } = await client.from("doutores_saldos_mensais").update(payloadSaldo).eq("id", saldoExistente.id);
      if (errorSaldo) throw errorSaldo;
    } else {
      const { error: errorInsertSaldo } = await client.from("doutores_saldos_mensais").insert({ competencia, doutor_id: doutorIdReal, ...payloadSaldo });
      if (errorInsertSaldo) throw errorInsertSaldo;
    }

    await sincronizarSaldosAdminNoDashboard();
    await atualizarDashboard();
    await carregarDoutoresAdmin();
    mostrarMensagemAdmin("Doutor salvo com sucesso.");
  } catch (err) {
    console.error("Erro ao salvar doutor:", err);
    mostrarMensagemAdmin(`Erro ao salvar doutor: ${err.message || "falha no banco de dados"}`, true);
  }
}

async function removerDoutor(id) {
  if (!confirm("Tem certeza que deseja excluir este doutor?")) return;
  try {
    mostrarMensagemAdmin("");
    if (!isUuid(id)) { mostrarMensagemAdmin("Este doutor ainda não existe no Supabase. Nada para excluir.", true); return; }
    const client = validarSupabasePronto();
    const { error: errorSaldo } = await client.from("doutores_saldos_mensais").delete().eq("doutor_id", id);
    if (errorSaldo) throw errorSaldo;
    const { error: errorDoutor } = await client.from("doutores_config").delete().eq("id", id);
    if (errorDoutor) throw errorDoutor;
    await sincronizarSaldosAdminNoDashboard();
    await atualizarDashboard();
    await carregarDoutoresAdmin();
    mostrarMensagemAdmin("Doutor removido com sucesso.");
  } catch (err) {
    console.error("Erro ao remover doutor:", err);
    mostrarMensagemAdmin(`Erro ao remover doutor: ${err.message || "falha no banco de dados"}`, true);
  }
}

async function adicionarDoutor() {
  try {
    mostrarMensagemAdmin("");
    const client = validarSupabasePronto();
    const nome = byId("novoNome")?.value.trim() || "";
    const credito = toNumber(byId("novoCredito")?.value, 0);
    const pixKey = byId("novaPixKey")?.value.trim() || "";
    const ativo = byId("novoAtivo")?.value === "true";
    const competencia = getCompetenciaAtual();
    if (!nome) { mostrarMensagemAdmin("Informe o nome do doutor.", true); return; }
    if (Number.isNaN(credito) || credito < 0) { mostrarMensagemAdmin("Informe um crédito válido.", true); return; }

    const { data: userData, error: errorUser } = await client.auth.getUser();
    if (errorUser) throw errorUser;
    const userAtual = userData?.user || null;
    const emailAtual = userAtual?.email || null;
    const nomeResponsavel = obterNomeResponsavelAtual(userAtual);

    const payloadDoutor = {
      nome, nome_normalizado: normalizarNome(nome),
      credito, pix_key: pixKey || null, ativo,
      updated_by_email: emailAtual, updated_by_nome: nomeResponsavel
    };

    const insertDoutor = await client.from("doutores_config").insert(payloadDoutor).select().single();
    if (insertDoutor.error) throw insertDoutor.error;
    const novoDoutor = insertDoutor.data;

    const payloadSaldo = {
      competencia, doutor_id: novoDoutor.id,
      credito_inicial: credito, utilizado: 0, credito_final: credito,
      ajuste_manual: 0, observacao: null,
      updated_by_email: emailAtual, updated_by_nome: nomeResponsavel
    };
    const insertSaldo = await client.from("doutores_saldos_mensais").insert(payloadSaldo);
    if (insertSaldo.error) {
      await client.from("doutores_config").delete().eq("id", novoDoutor.id);
      throw insertSaldo.error;
    }

    if (byId("novoNome"))    byId("novoNome").value    = "";
    if (byId("novoCredito")) byId("novoCredito").value  = "";
    if (byId("novaPixKey"))  byId("novaPixKey").value   = "";
    if (byId("novoAtivo"))   byId("novoAtivo").value    = "true";

    await sincronizarSaldosAdminNoDashboard();
    await atualizarDashboard();
    await carregarDoutoresAdmin();
    mostrarMensagemAdmin("Doutor adicionado com sucesso.");
  } catch (err) {
    console.error("Erro ao adicionar doutor:", err);
    const mensagem = [err?.message || "Erro desconhecido", err?.details ? `Detalhes: ${err.details}` : "", err?.hint ? `Dica: ${err.hint}` : "", err?.code ? `Código: ${err.code}` : ""].filter(Boolean).join(" | ");
    mostrarMensagemAdmin(mensagem, true);
  }
}

async function iniciarAplicacao() {
  try {
    if (!window.supabaseClient) {
      mostrarTelaLogin();
      mostrarMensagemAuth("Supabase não configurado. Verifique js/supabase-config.js.", true);
      return;
    }
    const client = validarSupabasePronto();
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    const session = data?.session || null;
    if (!session) { mostrarTelaLogin(); return; }

    const autorizado = await validarUsuarioAutorizado();
    if (!autorizado) {
      await client.auth.signOut();
      mostrarTelaLogin();
      mostrarMensagemAuth("Usuário sem permissão de acesso.", true);
      return;
    }

    currentUser = session.user;
    currentUserIsAdmin = await validarUsuarioAdmin();
    if (currentUserIsAdmin) byId("btnTabAdmin")?.classList.remove("hidden");
    else byId("btnTabAdmin")?.classList.add("hidden");

    mostrarApp();
    mostrarDashboard();
    preencherBadgeUsuario();

    try {
      await carregarDashboardInterno();
    } catch (errDashboard) {
      console.error("Erro ao carregar dashboard:", errDashboard);
      if (byId("tituloDashboard")) byId("tituloDashboard").textContent = "PIX Doutores";
      if (byId("subtituloDashboard")) byId("subtituloDashboard").textContent = "Erro ao carregar os dados da dashboard.";
      const p = errDashboard && errDashboard.porteiro;
      const motivo = p ? errDashboard.message + (p.erro === "local" && p.ip ? ` Internet deste computador: ${p.ip}. Se você está na clínica, peça para a gerência liberar este IP.` : "") : "Falha ao carregar os dados. Tente atualizar a página.";
      if (byId("subtituloDashboard")) byId("subtituloDashboard").textContent = p ? "Acesso aos dados bloqueado." : "Erro ao carregar os dados da dashboard.";
      if (byId("cardsResumo")) byId("cardsResumo").innerHTML = `<div class="stat-card" style="grid-column:1/-1"><div class="stat-title">Status</div><div class="stat-value" style="font-size:16px;line-height:1.5">${motivo.replace(/[<>&]/g, "")}</div></div>`;
      if (byId("tabelaPixMes")) byId("tabelaPixMes").innerHTML = `<tr><td colspan="7" class="empty-state">Erro ao carregar dados</td></tr>`;
    }
  } catch (erro) {
    console.error("Erro ao iniciar app:", erro);
    mostrarTelaLogin();
    mostrarMensagemAuth(erro.message || "Erro ao validar acesso.", true);
  }
}

// ─── EVENTOS ───
byId("loginForm")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const email = byId("email")?.value.trim() || "";
  const password = byId("password")?.value.trim() || "";
  mostrarMensagemAuth("");
  if (!email || !password) { mostrarMensagemAuth("Preencha e-mail e senha.", true); return; }
  try {
    await loginSupabase(email, password);
    const client = validarSupabasePronto();
    const { data } = await client.auth.getUser();
    currentUser = data?.user || null;
    currentUserIsAdmin = await validarUsuarioAdmin();
    if (currentUserIsAdmin) byId("btnTabAdmin")?.classList.remove("hidden");
    else byId("btnTabAdmin")?.classList.add("hidden");
    mostrarApp();
    mostrarDashboard();
    preencherBadgeUsuario();
    try { await carregarDashboardInterno(); } catch (e) { console.error(e); }
  } catch (erro) { console.error(erro); mostrarMensagemAuth(erro.message || "Não foi possível entrar.", true); }
});

byId("btnCriarAcesso")?.addEventListener("click", async () => {
  const email = byId("email")?.value.trim() || "";
  const password = byId("password")?.value.trim() || "";
  mostrarMensagemAuth("");
  if (!email || !password) { mostrarMensagemAuth("Preencha e-mail e senha para criar o acesso.", true); return; }
  try { await criarAcessoSupabase(email, password); mostrarMensagemAuth("Acesso criado com sucesso. Confira seu e-mail."); }
  catch (erro) { console.error(erro); mostrarMensagemAuth(erro.message || "Não foi possível criar o acesso.", true); }
});

byId("btnForgotPassword")?.addEventListener("click", async () => {
  const email = byId("email")?.value.trim() || "";
  if (!email) { mostrarMensagemAuth("Digite seu e-mail para recuperar a senha.", true); return; }
  try { await enviarRecuperacaoSenha(email); mostrarMensagemAuth("Enviamos um link de recuperação para seu e-mail."); }
  catch (erro) { console.error(erro); mostrarMensagemAuth("Não foi possível enviar o e-mail de recuperação.", true); }
});

byId("btnLogout")?.addEventListener("click", async () => {
  try { await logoutSupabase(); } catch (err) { console.error(err); }
  currentUser = null; currentUserIsAdmin = false; dashboardData = null;
  mostrarTelaLogin();
});

byId("btnTabDashboard")?.addEventListener("click", () => mostrarDashboard());

byId("btnTabAdmin")?.addEventListener("click", async () => {
  if (!currentUserIsAdmin) return;
  mostrarAdmin();
  await carregarDoutoresAdmin();
});

byId("btnAdicionarDoutor")?.addEventListener("click", adicionarDoutor);

byId("filtroMes")?.addEventListener("change", async () => {
  if (!dashboardData) return;
  cidadesAtuaisCompetencia = "";
  const adminMes = byId("filtroMesAdmin");
  if (adminMes) adminMes.value = getCompetenciaAtual();
  preencherFiltroCidade();
  preencherFiltroDoutor();
  await sincronizarSaldosAdminNoDashboard();
  await atualizarDashboard();
  if (!byId("adminView")?.classList.contains("hidden")) await carregarDoutoresAdmin();
});

byId("filtroCidade")?.addEventListener("change", () => atualizarDashboard());
byId("filtroDoutor")?.addEventListener("change", () => atualizarDashboard());

byId("btnLimpar")?.addEventListener("click", async () => {
  const filtroMes = byId("filtroMes");
  if (filtroMes) filtroMes.value = dashboardData?.competencia_padrao || "2026-01";
  preencherFiltroCidade();
  preencherFiltroDoutor();
  byId("filtroCidade") && (byId("filtroCidade").selectedIndex = 0);
  byId("filtroDoutor") && (byId("filtroDoutor").selectedIndex = 0);
  await sincronizarSaldosAdminNoDashboard();
  await atualizarDashboard();
});

byId("btnExportar")?.addEventListener("click", exportarCSV);

window.salvarDoutor = salvarDoutor;
window.removerDoutor = removerDoutor;
window.salvarCidadeAtualDoutor = salvarCidadeAtualDoutor;

if (window.supabaseClient) {
  window.supabaseClient.auth.onAuthStateChange(async (_event, session) => {
    if (!session) { currentUser = null; currentUserIsAdmin = false; mostrarTelaLogin(); return; }
    currentUser = session.user;
  });
}

iniciarAplicacao();
