import type { PaperDocument } from '../../types/document';

export function createStarterDocuments(): PaperDocument[] {
  const now = Date.now();

  const paper: PaperDocument = {
    id: 'doc-revise-main',
    slug: 'adaptive-block-sparse-attention',
    metadata: {
      title: 'Adaptive Block-Sparse Attention for Long-Context Reasoning',
      shortTitle: 'Adaptive Block-Sparse Attention',
      authors: [
        {
          name: 'Elena Rostova',
          affiliation: 'Department of Computer Science',
          email: 'erostova@example.edu',
          equalContribution: true,
          corresponding: true,
        },
        {
          name: 'Marcus Chen',
          affiliation: 'Laboratory for Machine Intelligence',
          email: 'mchen@example.edu',
          equalContribution: true,
        },
      ],
      date: '2025-05-15',
      abstract:
        'Dense self-attention scales quadratically with sequence length $N$, creating a bottleneck for long-context reasoning models. We introduce **Adaptive Block-Sparse Attention (ABSA)**, a routing layer that allocates compute dynamically across semantic key blocks using compressed query sketches, preserving full-attention fidelity up to $O(\\epsilon)$ whenever the attention spectrum decays polynomially.',
      keywords: ['Sparse Attention', 'Transformers', 'Long-Context Reasoning'],
      bibliographyStyle: 'authoryear',
    },
    body: `# Adaptive Block-Sparse Attention for Long-Context Reasoning

Dense self-attention scales quadratically with sequence length $N$, creating a fundamental bottleneck for long-context reasoning models. Prior sparse architectures [@vaswani2017attention; @beltagy2020longformer] rely on fixed geometric windows or static hash buckets, which break down whenever long-range dependencies shift unpredictably across reasoning chains.

In this note, we ask a simple question: *how much of the dense attention matrix is genuinely required to preserve downstream reasoning accuracy?* **We show that adaptive block-level routing preserves full-attention fidelity up to $O(\\epsilon)$ while cutting prefill latency by $3.8\\times$ at $N = 128\\text{k}$.** Building on compute-optimal scaling analyses [@hoffmann2022chinchilla; @kaplan2020scaling], we formulate dynamic routing as top-$k$ importance sampling over compressed key summaries compatible with fused attention kernels [@dao2022flashattention].

## Routing Formulation {#sec:method}

Let $Q, K, V \\in \\R^{N \\times d}$ denote the query, key, and value matrices for a single attention head, partitioned into contiguous blocks of size $B$ so that $M = N / B$ blocks span the sequence. For each key block $j \\in \\{1, \\dots, M\\}$, we maintain a lightweight summary vector $\\bar{k}_j = \\frac{1}{B} \\sum_{t \\in \\mathcal{B}_j} k_t \\in \\R^d$ and a block-level log-norm bias $b_j$.

Given a query block $Q_i \\in \\R^{B \\times d}$, we compute coarse routing scores $S_{ij} = \\frac{1}{\\sqrt{d}} \\bar{q}_i^\\top \\bar{k}_j + b_j$ and select the active index set $\\mathcal{I}_i = \\operatorname{TopK}_j(S_{ij}, k) \\cup \\{i - 1, i\\}$. The sparse output for token $t \\in \\mathcal{B}_i$ is then defined as:

$$
\\operatorname{ABSA}(q_t, K, V) = \\sum_{j \\in \\mathcal{I}_i} \\sum_{s \\in \\mathcal{B}_j} \\frac{\\exp(q_t^\\top k_s / \\sqrt{d})}{Z_t(\\mathcal{I}_i)} v_s, \\qquad Z_t(\\mathcal{I}_i) = \\sum_{j \\in \\mathcal{I}_i} \\sum_{s \\in \\mathcal{B}_j} \\exp(q_t^\\top k_s / \\sqrt{d}). \\label{eq:absa}
$$

To train routing scores end-to-end without discrete top-$k$ variance, we apply a straight-through auxiliary distillation loss matching the block-level KL divergence against a $1\\%$ stochastic dense probe:

$$
\\mathcal{L}_{\\text{route}} = \\frac{1}{M} \\sum_{i=1}^{M} \\KL\\!\\left(p^{\\text{dense}}_i \\,\\middle\\|\\, \\softmax(S_i / \\tau)\\right), \\label{eq:route-loss}
$$

where $\\tau > 0$ is a learned temperature parameter.[^temp]

### Theoretical Guarantees {#sec:theory}

::: definition {#def:decay "Polynomial Attention Decay"}
A sequence of normalized attention weights $\\alpha_{(1)} \\ge \\alpha_{(2)} \\ge \\dots \\ge \\alpha_{(M)}$ ordered across key blocks exhibits $\\gamma$-polynomial decay if there exists $C_0 > 0$ and $\\gamma > 1$ such that $\\alpha_{(r)} \\le C_0 r^{-\\gamma}$ for all ranks $r \\in \\{1, \\dots, M\\}$.
:::

::: theorem {#thm:spectral "Spectral Approximation of ABSA"}
Suppose the block-aggregated attention distribution satisfies $\\gamma$-polynomial decay ([@def:decay]) with $\\gamma > 1$, and value norms satisfy $\\norm{v_s}_2 \\le R$. Then for any error tolerance $\\epsilon \\in (0, 1)$, selecting $k = \\lceil (2 C_0 R / ((\\gamma - 1)\\epsilon))^{1/(\\gamma - 1)} \\rceil$ blocks in [@eq:absa] guarantees:

$$*
\\norm{\\operatorname{ABSA}(q_t, K, V) - \\operatorname{Attn}(q_t, K, V)}_2 \\le \\epsilon.
$$
:::

::: proof
Let $\\Omega_i = \\{1, \\dots, M\\} \\setminus \\mathcal{I}_i$ denote the dropped key blocks and define the discarded probability mass $\\delta_t = \\sum_{j \\in \\Omega_i} \\alpha_{tj}$. By the triangle inequality and convexity of the value hull, the output perturbation satisfies $\\norm{\\operatorname{ABSA} - \\operatorname{Attn}}_2 \\le 2 R \\delta_t$. Integrating the tail bound from rank $k$ to $M$ gives $\\delta_t \\le \\int_k^\\infty C_0 r^{-\\gamma}\\,dr = \\frac{C_0}{\\gamma - 1} k^{1 - \\gamma}$. Substituting our choice of $k$ yields $2 R \\delta_t \\le \\epsilon$, completing the proof.
:::

## Empirical Results {#sec:experiments}

We evaluate ABSA across $1.3\\text{B}$ and $7\\text{B}$ parameter Transformer models trained on $300\\text{B}$ tokens with context windows up to $128\\text{k}$.

| Model Variant | Context | Perplexity $\\downarrow$ | Recall (%) $\\uparrow$ | Prefill Speedup | KV Memory |
| :--- | :---: | :---: | :---: | :---: | ---: |
| Dense Attention | 128k | **11.42** | 84.6 | $1.00\\times$ | 100% |
| Sliding Window ($W=4\\text{k}$) | 128k | 12.91 | 51.3 | $4.12\\times$ | 18% |
| Static Block-Sparse | 128k | 11.88 | 74.2 | $3.45\\times$ | 26% |
| **ABSA (Ours, $k=16$)** | 128k | 11.44 | **84.3** | **$3.81\\times$** | **22%** |
Table: Comparison of long-context attention mechanisms at $N = 128\\text{k}$. {#tab:benchmarks}

As summarized in [@tab:benchmarks], static sliding windows degrade sharply on multi-hop retrieval tasks, whereas dynamic block routing in [@sec:method] retains near-lossless accuracy while reducing KV-cache footprint by $78\\%$.

[^temp]: In all experiments we initialize $\\tau = 1.0$ and anneal linearly to $0.25$ over the first $5\\%$ of training steps.
`,
    bibtex: `@article{vaswani2017attention,
  title   = {Attention Is All You Need},
  author  = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki and Uszkoreit, Jakob and Jones, Llion and Gomez, Aidan N. and Kaiser, Lukasz and Polosukhin, Illia},
  journal = {CoRR},
  year    = {2017}
}

@article{dao2022flashattention,
  title   = {FlashAttention: Fast and Memory-Efficient Exact Attention with IO-Awareness},
  author  = {Dao, Tri and Fu, Daniel Y. and Ermon, Stefano and Rudra, Atri and R\\'e, Christopher},
  journal = {CoRR},
  year    = {2022}
}

@article{hoffmann2022chinchilla,
  title   = {Training Compute-Optimal Large Language Models},
  author  = {Hoffmann, Jordan and Borgeaud, Sebastian and Mensch, Arthur and others},
  journal = {CoRR},
  year    = {2022}
}

@article{kaplan2020scaling,
  title   = {Scaling Laws for Neural Language Models},
  author  = {Kaplan, Jared and McCandlish, Sam and Henighan, Tom and others},
  journal = {CoRR},
  year    = {2020}
}

@article{beltagy2020longformer,
  title   = {Longformer: The Long-Document Transformer},
  author  = {Beltagy, Iz and Peters, Matthew E. and Cohan, Arman},
  journal = {CoRR},
  year    = {2020}
}`,
    createdAt: now - 3600_000,
    updatedAt: now - 120_000,
  };

  return [paper];
}
