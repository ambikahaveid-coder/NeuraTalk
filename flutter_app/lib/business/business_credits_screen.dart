import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../services/api_service.dart';
import '../theme/app_theme.dart';
import '../widgets/nt_ui.dart';
import 'business_account.dart';
import 'business_invoices_screen.dart';

String _rs(num paise, {int digits = 2}) {
  final v = paise / 100;
  return '₹${digits == 0 && v == v.roundToDouble() ? v.toStringAsFixed(0) : v.toStringAsFixed(2)}';
}

const _category = {
  'marketing': 'Offers', 'utility': 'Order & account updates', 'authentication': 'Verification codes',
  'service': 'Replies to customers', 'free_entry_point': 'Free after an ad chat', 'refund': 'Refunds (not delivered)',
};

/// What is free and what is refunded (server: messaging/pricing.ts, same model as WhatsApp Business).
String _freeRulesText(Map<String, dynamic> rates, Map<String, dynamic> thisMonth) {
  String n(Object? v) => ((v as num?) ?? 0).toInt().toString();
  final parts = <String>[];
  if (rates['freeReplies'] == false) {
    parts.add('Replies to a customer who wrote in the last 24 hours: first ${n(rates['freeServicePerMonth'])} a month free '
        '(${n(thisMonth['replies'])} used), then ${_rs((rates['servicePaise'] as num?) ?? 0)} each.');
  } else {
    parts.add('Replies to a customer who wrote in the last 24 hours: free.');
  }
  final hours = ((rates['freeEntryHours'] as num?) ?? 0).toInt();
  if (hours > 0) parts.add('Everything is free for $hours hours after a customer starts a chat from your ad.');
  final tiers = (rates['volumeTiers'] as List? ?? const []).whereType<Map>().toList();
  if (tiers.isNotEmpty) {
    parts.add('Monthly discount on updates and codes: ${tiers.map((t) => '${t['discountPercent']}% off from ${t['fromMessages']}').join(', ')}.');
  }
  parts.add('You pay only for messages that reach the customer; undelivered ones are refunded. Customers not on NeuraTalk: never charged.');
  return parts.join(' ');
}
const _methods = {'upi': 'UPI', 'bank_transfer': 'Bank transfer', 'cheque': 'Cheque', 'cash_deposit': 'Cash deposit'};

/// Message credits: balance, prices, buy credit (pay by UPI/bank, send the
/// UTR, NeuraTalk confirms and adds it), payments and spending.
class BusinessCreditsScreen extends StatefulWidget {
  const BusinessCreditsScreen({super.key});

  @override
  State<BusinessCreditsScreen> createState() => _BusinessCreditsScreenState();
}

class _BusinessCreditsScreenState extends State<BusinessCreditsScreen> {
  Map<String, dynamic>? _d;
  String? _error;

  String get _base => '${context.read<BusinessAccount>().base}/credits';
  /// Who the business buys from: its partner (reseller), or NeuraTalk.
  Map<String, dynamic>? get _partner => _d?['managedBy'] is Map ? Map<String, dynamic>.from(_d!['managedBy'] as Map) : null;
  String get _seller => '${_partner?['brandName'] ?? 'NeuraTalk'}';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  Future<void> _load() async {
    try {
      final res = await ApiService.get(_base);
      if (mounted) setState(() { _d = Map<String, dynamic>.from(res as Map); _error = null; });
    } catch (e) {
      if (mounted) setState(() => _error = e is ApiException ? e.message : 'Check your connection and try again.');
    }
  }

  Future<void> _buy(Map<String, dynamic>? pack) async {
    final account = context.read<BusinessAccount>();
    final sent = await Navigator.push<bool>(context, MaterialPageRoute(
      builder: (_) => ChangeNotifierProvider<BusinessAccount>.value(
        value: account,
        child: _BuyScreen(pack: pack, seller: _seller, payment: Map<String, dynamic>.from(_d!['payment'] as Map), minPaise: ((_d!['customAmount'] as Map)['minPaise'] as num).toInt()),
      ),
    ));
    if (sent == true) {
      await _load();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Sent. $_seller adds the credit after checking the payment, usually within a working day.')));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final d = _d;
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('Wallet & plan')),
      body: _error != null
          ? NtEmptyState(icon: Icons.wifi_off, title: "Couldn't load credits", message: _error!, error: true, actionLabel: 'Try again', onAction: _load)
          : d == null
              ? Center(child: CircularProgressIndicator(color: AppColors.cyan))
              : RefreshIndicator(onRefresh: _load, child: _body(d)),
    );
  }

  Widget _card({required Widget child, EdgeInsets margin = const EdgeInsets.fromLTRB(16, 12, 16, 0)}) => Container(
        margin: margin,
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(14), border: Border.all(color: AppColors.border)),
        child: child,
      );

  Widget _body(Map<String, dynamic> d) {
    final rates = Map<String, dynamic>.from(d['rates'] as Map);
    final packs = (d['packs'] as List? ?? const []).whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList();
    final requests = (d['requests'] as List? ?? const []).whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList();
    final usage = (d['usage'] as List? ?? const []).whereType<Map>().toList();
    final byCat = <String, (int, int)>{};
    for (final u in usage) {
      final c = '${u['category']}';
      final prev = byCat[c] ?? (0, 0);
      byCat[c] = (prev.$1 + ((u['messages'] as num?)?.toInt() ?? 0), prev.$2 + ((u['amountPaise'] as num?)?.toInt() ?? 0));
    }
    final paymentReady = (d['payment'] as Map?)?['ready'] == true;
    final plan = d['plan'] is Map ? Map<String, dynamic>.from(d['plan'] as Map) : null;
    final plans = (d['plans'] as List? ?? const []).whereType<Map>().map((m) => {...Map<String, dynamic>.from(m), 'isPlan': true}).toList();
    String day(Object? iso) {
      final t = iso == null ? null : DateTime.tryParse('$iso')?.toLocal();
      if (t == null) return '';
      const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      return '${t.day} ${m[t.month - 1]} ${t.year}';
    }
    final planWarning = plan == null
        ? null
        : plan['suspended'] == true
            ? 'Your business is paused because the plan ended. Buy a plan below; it starts when NeuraTalk confirms the payment.'
            : plan['inGrace'] == true
                ? 'Your plan ended. Renew by ${day(plan['graceEndsAt'])} or your business account will be paused.'
                : plan['endingSoon'] == true
                    ? 'Your plan ends on ${day(plan['endsAt'])}. Renew it so calls keep working.'
                    : null;

    final partner = _partner;
    return ListView(padding: const EdgeInsets.only(bottom: 32), children: [
      if (partner != null)
        _card(child: Row(children: [
          CircleAvatar(
            backgroundColor: AppColors.blueTint,
            child: Text('${partner['brandName']}'.isEmpty ? '?' : '${partner['brandName']}'.substring(0, 1), style: TextStyle(color: AppColors.cyan, fontWeight: FontWeight.w800)),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('Managed by ${partner['brandName']}', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w700)),
              Text(
                'You buy credit and plans from ${partner['brandName']}. Help: ${[partner['supportEmail'], partner['supportPhone']].where((v) => v != null && '$v'.isNotEmpty).join(' · ')}',
                style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5),
              ),
            ]),
          ),
        ])),
      if (planWarning != null)
        Container(
          margin: const EdgeInsets.fromLTRB(16, 12, 16, 0),
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(
            color: (plan!['endingSoon'] == true ? AppColors.orange : AppColors.red).withValues(alpha: 0.10),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Text(planWarning, style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
        ),
      if (d['isLow'] == true)
        Container(
          margin: const EdgeInsets.fromLTRB(16, 12, 16, 0),
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(color: AppColors.orange.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(12)),
          child: Text('Balance is low. When it runs out, offers, updates and codes stop sending. Replies to customers who wrote to you stay free.',
              style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
        ),
      _card(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('Balance', style: TextStyle(color: AppColors.textSecondary)),
        const SizedBox(height: 4),
        Text(_rs(d['balancePaise'] as num), style: TextStyle(color: AppColors.ink, fontSize: 32, fontWeight: FontWeight.w800)),
        if (d['daysLeft'] != null) Text('About ${d['daysLeft']} days at your usual pace', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
        const SizedBox(height: 4),
        Text('Spent in 30 days: ${_rs(d['spent30dPaise'] as num)}', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
      ])),
      _card(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('Your plan (AI translated calls)', style: TextStyle(color: AppColors.textSecondary)),
        const SizedBox(height: 4),
        Text('${plan?['name'] ?? 'No plan'}', style: TextStyle(color: AppColors.ink, fontSize: 18, fontWeight: FontWeight.w800)),
        if (plan != null)
          Text(
            '${plan['minutesRemaining'] ?? 0} AI minutes left'
            '${plan['endsAt'] != null && plan['inGrace'] != true && plan['suspended'] != true ? ' · ends ${day(plan['endsAt'])}' : ''}',
            style: TextStyle(color: AppColors.textSecondary, fontSize: 13),
          ),
        const SizedBox(height: 6),
        Text('When plan minutes run out, calls are paid from your balance. Messages are always paid from your balance. Plans don\'t renew on their own.',
            style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
      ])),
      _card(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          Expanded(child: Text('Price per delivered message', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w700))),
          if (rates['special'] == true) Chip(label: const Text('Special rate'), visualDensity: VisualDensity.compact, backgroundColor: AppColors.blueTint),
        ]),
        const SizedBox(height: 6),
        _line('Offers', _rs(rates['marketingPaise'] as num)),
        _line('Order & account updates', _rs(rates['utilityPaise'] as num)),
        _line('Verification codes', _rs(rates['otpPaise'] as num)),
        const SizedBox(height: 6),
        Text(_freeRulesText(rates, d['thisMonth'] is Map ? Map<String, dynamic>.from(d['thisMonth'] as Map) : const {}),
            style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
      ])),
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 20, 16, 4),
        child: Text('BUY CREDIT OR A PLAN', style: TextStyle(color: AppColors.textMuted, fontSize: 12.5, fontWeight: FontWeight.w700, letterSpacing: 0.6)),
      ),
      if (!paymentReady)
        Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: Text(
          partner != null
              ? '${partner['brandName']} hasn\'t added its payment details yet. Contact them to buy credit.'
              : 'Payment details aren\'t set up yet. Write to support@mindwhile.com to buy credit.',
          style: TextStyle(color: AppColors.textSecondary)))
      else ...[
        for (final p in packs)
          ListTile(
            onTap: () => _buy(p),
            leading: CircleAvatar(backgroundColor: AppColors.blueTint, child: Icon(Icons.account_balance_wallet_outlined, color: AppColors.cyan)),
            title: Text('${p['name']} · ${_rs(p['pricePaise'] as num, digits: 0)}', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
            subtitle: Text('You get ${_rs(p['creditPaise'] as num, digits: 0)} credit${((p['bonusPaise'] as num?) ?? 0) > 0 ? ' (+${_rs(p['bonusPaise'] as num, digits: 0)} bonus)' : ''}',
                style: TextStyle(color: AppColors.textSecondary)),
            trailing: const Icon(Icons.chevron_right),
          ),
        ListTile(
          onTap: () => _buy(null),
          leading: CircleAvatar(backgroundColor: AppColors.blueTint, child: Icon(Icons.edit_outlined, color: AppColors.cyan)),
          title: Text('Other amount', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
          subtitle: Text('From ${_rs(((d['customAmount'] as Map)['minPaise'] as num), digits: 0)}', style: TextStyle(color: AppColors.textSecondary)),
          trailing: const Icon(Icons.chevron_right),
        ),
        for (final p in plans)
          ListTile(
            onTap: () => _buy(p),
            leading: CircleAvatar(backgroundColor: AppColors.blueTint, child: Icon(Icons.call_outlined, color: AppColors.cyan)),
            title: Text('Plan: ${p['name']} · ${_rs(p['pricePaise'] as num, digits: 0)}', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
            subtitle: Text('${p['includedMinutes']} AI minutes · ${p['durationDays']} days', style: TextStyle(color: AppColors.textSecondary)),
            trailing: const Icon(Icons.chevron_right),
          ),
      ],
      if (partner == null)
        _card(
          margin: const EdgeInsets.fromLTRB(16, 16, 16, 0),
          child: InkWell(
            onTap: () {
              final account = context.read<BusinessAccount>();
              Navigator.push(context, MaterialPageRoute(builder: (_) => ChangeNotifierProvider<BusinessAccount>.value(value: account, child: const BusinessInvoicesScreen())));
            },
            child: Row(children: [
              Icon(Icons.receipt_long_outlined, color: AppColors.cyan),
              const SizedBox(width: 12),
              Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('GST invoices', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w700)),
                Text('An invoice for every confirmed payment. Add your GSTIN here.', style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
              ])),
              const Icon(Icons.chevron_right),
            ]),
          ),
        ),
      if (requests.isNotEmpty) ...[
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 20, 16, 4),
          child: Text('YOUR PAYMENTS', style: TextStyle(color: AppColors.textMuted, fontSize: 12.5, fontWeight: FontWeight.w700, letterSpacing: 0.6)),
        ),
        for (final r in requests) _requestTile(r),
      ],
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 20, 16, 4),
        child: Text('WHERE THE MONEY WENT (30 DAYS)', style: TextStyle(color: AppColors.textMuted, fontSize: 12.5, fontWeight: FontWeight.w700, letterSpacing: 0.6)),
      ),
      if (byCat.isEmpty)
        Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: Text('No paid messages yet.', style: TextStyle(color: AppColors.textSecondary)))
      else
        for (final e in byCat.entries)
          ListTile(
            dense: true,
            title: Text(_category[e.key] ?? e.key, style: TextStyle(color: AppColors.ink)),
            subtitle: Text('${e.value.$1} messages', style: TextStyle(color: AppColors.textSecondary)),
            trailing: Text(_rs(e.value.$2), style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w700)),
          ),
    ]);
  }

  Widget _line(String label, String value) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 2),
        child: Row(children: [
          Expanded(child: Text(label, style: TextStyle(color: AppColors.textPrimary))),
          Text(value, style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w700)),
        ]),
      );

  Widget _requestTile(Map<String, dynamic> r) {
    final status = '${r['status']}';
    final isPlan = r['kind'] == 'plan';
    final (label, color, icon) = switch (status) {
      'approved' => (isPlan ? 'Plan started' : 'Credit added', AppColors.green, Icons.check_circle),
      'rejected' => ('Not confirmed', AppColors.red, Icons.cancel),
      'cancelled' => ('Cancelled', AppColors.textMuted, Icons.cancel_outlined),
      _ => ('Waiting for confirmation', AppColors.orange, Icons.schedule),
    };
    return ListTile(
      leading: Icon(icon, color: color),
      title: Text(isPlan ? 'Plan: ${r['planName'] ?? 'plan'} · paid ${_rs(r['pricePaise'] as num)}' : 'Paid ${_rs(r['pricePaise'] as num)} → ${_rs(r['creditPaise'] as num)}', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
      subtitle: Text(
        '${_methods[r['method']] ?? r['method']} · ${r['paymentReference']}\n$label${status == 'rejected' && r['decisionNote'] != null ? ': ${r['decisionNote']}' : ''}',
        style: TextStyle(color: status == 'rejected' ? AppColors.red : AppColors.textSecondary),
      ),
      isThreeLine: true,
      trailing: status == 'pending'
          ? TextButton(
              onPressed: () async {
                try {
                  await ApiService.post('$_base/requests/${r['id']}/cancel', {});
                  await _load();
                } catch (e) {
                  if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : "Couldn't cancel.")));
                }
              },
              child: const Text('Cancel'),
            )
          : null,
    );
  }
}

class _BuyScreen extends StatefulWidget {
  const _BuyScreen({required this.pack, required this.payment, required this.minPaise, this.seller = 'NeuraTalk'});
  final String seller;
  final Map<String, dynamic>? pack;
  final Map<String, dynamic> payment;
  final int minPaise;

  @override
  State<_BuyScreen> createState() => _BuyScreenState();
}

class _BuyScreenState extends State<_BuyScreen> {
  final _amount = TextEditingController();
  final _ref = TextEditingController();
  String _method = 'upi';
  bool _sending = false;

  int get _payPaise => widget.pack != null ? (widget.pack!['pricePaise'] as num).toInt() : ((double.tryParse(_amount.text.trim()) ?? 0) * 100).round();

  @override
  void dispose() {
    _amount.dispose();
    _ref.dispose();
    super.dispose();
  }

  Future<void> _openUpi() async {
    final p = widget.payment;
    final uri = Uri(scheme: 'upi', host: 'pay', queryParameters: {
      'pa': '${p['upiId']}',
      if ('${p['payeeName']}'.isNotEmpty) 'pn': '${p['payeeName']}',
      'am': (_payPaise / 100).toStringAsFixed(2),
      'cu': 'INR',
      'tn': 'NeuraTalk message credit',
    });
    final ok = await launchUrl(uri, mode: LaunchMode.externalApplication).catchError((_) => false);
    if (!ok && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('No UPI app found. Pay to the UPI ID shown here from any app.')));
    }
  }

  Future<void> _send() async {
    setState(() => _sending = true);
    try {
      await ApiService.post('${context.read<BusinessAccount>().base}/credits/requests', {
        if (widget.pack?['isPlan'] == true) 'planId': widget.pack!['id']
        else if (widget.pack != null) 'packId': widget.pack!['id']
        else 'amountPaise': _payPaise,
        'method': _method,
        'paymentReference': _ref.text.trim(),
      });
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) {
        setState(() => _sending = false);
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e is ApiException ? e.message : "Couldn't send. Try again.")));
      }
    }
  }

  Widget _copy(String label, String value) {
    if (value.isEmpty) return const SizedBox.shrink();
    return ListTile(
      dense: true,
      contentPadding: EdgeInsets.zero,
      title: Text(label, style: TextStyle(color: AppColors.textSecondary)),
      subtitle: SelectableText(value, style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600, fontSize: 15)),
      trailing: IconButton(
        tooltip: 'Copy $label',
        icon: const Icon(Icons.copy, size: 20),
        onPressed: () {
          Clipboard.setData(ClipboardData(text: value));
          ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$label copied')));
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.payment;
    final amountOk = widget.pack != null || _payPaise >= widget.minPaise;
    final canSend = !_sending && amountOk && _ref.text.trim().length >= 6;
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: Text(widget.pack != null ? 'Buy ${widget.pack!['name']}' : 'Buy credit')),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        Text('1. Pay ${widget.seller}', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w700, fontSize: 16)),
        const SizedBox(height: 8),
        if (widget.pack == null)
          TextField(
            controller: _amount,
            keyboardType: TextInputType.number,
            onChanged: (_) => setState(() {}),
            decoration: InputDecoration(labelText: 'Amount in ₹', helperText: 'At least ${_rs(widget.minPaise, digits: 0)}', prefixText: '₹ '),
          )
        else
          Text(
            widget.pack!['isPlan'] == true
                ? 'Pay ${_rs(_payPaise)} · ${widget.pack!['includedMinutes']} AI minutes for ${widget.pack!['durationDays']} days, starting when NeuraTalk confirms'
                : 'Pay ${_rs(_payPaise)} · you get ${_rs(widget.pack!['creditPaise'] as num)} credit',
            style: TextStyle(color: AppColors.textPrimary, fontSize: 15)),
        const SizedBox(height: 8),
        if ('${p['upiId']}'.isNotEmpty) ...[
          FilledButton.icon(
            onPressed: amountOk ? _openUpi : null,
            icon: const Icon(Icons.qr_code_2),
            label: Text('Pay ${amountOk ? _rs(_payPaise) : ''} with a UPI app'),
          ),
          const SizedBox(height: 4),
        ],
        _copy('UPI ID', '${p['upiId'] ?? ''}'),
        _copy('Name', '${p['payeeName'] ?? ''}'),
        _copy('Bank', '${p['bankName'] ?? ''}'),
        _copy('Account number', '${p['accountNumber'] ?? ''}'),
        _copy('IFSC', '${p['ifsc'] ?? ''}'),
        if ('${p['note'] ?? ''}'.isNotEmpty) Text('${p['note']}', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
        const SizedBox(height: 20),
        Text('2. Tell us how you paid', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w700, fontSize: 16)),
        const SizedBox(height: 8),
        DropdownButtonFormField<String>(
          initialValue: _method,
          decoration: const InputDecoration(labelText: 'Paid by'),
          items: [for (final e in _methods.entries) DropdownMenuItem(value: e.key, child: Text(e.value))],
          onChanged: (v) => setState(() => _method = v ?? 'upi'),
        ),
        const SizedBox(height: 8),
        TextField(
          controller: _ref,
          maxLength: 40,
          onChanged: (_) => setState(() {}),
          decoration: const InputDecoration(labelText: 'UTR / transaction reference', helperText: 'In your UPI or bank app, under the payment details', helperMaxLines: 2),
        ),
        const SizedBox(height: 16),
        FilledButton(
          onPressed: canSend ? _send : null,
          child: _sending ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Text("I've paid — send for confirmation"),
        ),
        const SizedBox(height: 8),
        Text('The payment is checked with the bank, then you get the credit or the plan starts. Each payment reference can be used once.',
            style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
      ]),
    );
  }
}
