import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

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

/// Message credits: balance, plan, prices, past payments and spending.
/// Credit and plans are not sold in the app (Google Play payments policy):
/// the business buys them outside the app and NeuraTalk adds them.
class BusinessCreditsScreen extends StatefulWidget {
  const BusinessCreditsScreen({super.key});

  @override
  State<BusinessCreditsScreen> createState() => _BusinessCreditsScreenState();
}

class _BusinessCreditsScreenState extends State<BusinessCreditsScreen> {
  Map<String, dynamic>? _d;
  String? _error;

  String get _base => '${context.read<BusinessAccount>().base}/credits';
  Map<String, dynamic>? get _partner => _d?['managedBy'] is Map ? Map<String, dynamic>.from(_d!['managedBy'] as Map) : null;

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
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(20), border: Border.all(color: AppColors.border)),
        child: child,
      );

  Widget _body(Map<String, dynamic> d) {
    final rates = Map<String, dynamic>.from(d['rates'] as Map);
    final requests = (d['requests'] as List? ?? const []).whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList();
    final usage = (d['usage'] as List? ?? const []).whereType<Map>().toList();
    final byCat = <String, (int, int)>{};
    for (final u in usage) {
      final c = '${u['category']}';
      final prev = byCat[c] ?? (0, 0);
      byCat[c] = (prev.$1 + ((u['messages'] as num?)?.toInt() ?? 0), prev.$2 + ((u['amountPaise'] as num?)?.toInt() ?? 0));
    }
    final plan = d['plan'] is Map ? Map<String, dynamic>.from(d['plan'] as Map) : null;
    String day(Object? iso) {
      final t = iso == null ? null : DateTime.tryParse('$iso')?.toLocal();
      if (t == null) return '';
      const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      return '${t.day} ${m[t.month - 1]} ${t.year}';
    }
    final planWarning = plan == null
        ? null
        : plan['suspended'] == true
            ? 'Your business is paused because the plan ended.'
            : plan['inGrace'] == true
                ? 'Your plan ended. If it isn\'t renewed by ${day(plan['graceEndsAt'])}, your business account will be paused.'
                : plan['endingSoon'] == true
                    ? 'Your plan ends on ${day(plan['endsAt'])}.'
                    : null;

    final partner = _partner;
    return ListView(padding: const EdgeInsets.only(bottom: 32), children: [
      if (partner != null)
        _card(child: Row(children: [
          CircleAvatar(
            backgroundColor: AppColors.blueTint,
            child: Text('${partner['brandName']}'.isEmpty ? '?' : '${partner['brandName']}'.substring(0, 1), style: TextStyle(color: AppColors.cyan, fontWeight: FontWeight.w600)),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('Managed by ${partner['brandName']}', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
              Text(
                'Help: ${[partner['supportEmail'], partner['supportPhone']].where((v) => v != null && '$v'.isNotEmpty).join(' · ')}',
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
      Container(
        margin: const EdgeInsets.fromLTRB(16, 12, 16, 0),
        padding: const EdgeInsets.all(20),
        decoration: BoxDecoration(gradient: AppColors.brandGradient, borderRadius: BorderRadius.circular(20)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Text('Balance', style: TextStyle(color: AppColors.onAccent, fontSize: 15, fontWeight: FontWeight.w600)),
          const SizedBox(height: 4),
          Text(_rs(d['balancePaise'] as num), style: const TextStyle(color: AppColors.onAccent, fontSize: 36, fontWeight: FontWeight.w600)),
          const SizedBox(height: 4),
          Text(
            [if (d['daysLeft'] != null) 'About ${d['daysLeft']} days at your usual pace', 'Spent in 30 days: ${_rs(d['spent30dPaise'] as num)}'].join('\n'),
            style: const TextStyle(color: AppColors.onAccent, fontSize: 14, height: 1.45),
          ),
        ]),
      ),
      _card(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('Your plan (AI translated calls)', style: TextStyle(color: AppColors.textSecondary)),
        const SizedBox(height: 4),
        Text('${plan?['name'] ?? 'No plan'}', style: TextStyle(color: AppColors.ink, fontSize: 18, fontWeight: FontWeight.w600)),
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
          Expanded(child: Text('Price per delivered message', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600))),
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
                Text('GST invoices', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
                Text('An invoice for every confirmed payment. Add your GSTIN here.', style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
              ])),
              const Icon(Icons.chevron_right),
            ]),
          ),
        ),
      if (requests.isNotEmpty) ...[
        const NtGroupLabel('Your payments'),
        for (final r in requests) _requestTile(r),
      ],
      const NtGroupLabel('Where the money went (30 days)'),
      if (byCat.isEmpty)
        Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: Text('No paid messages yet.', style: TextStyle(color: AppColors.textSecondary)))
      else
        for (final e in byCat.entries)
          ListTile(
            dense: true,
            title: Text(_category[e.key] ?? e.key, style: TextStyle(color: AppColors.ink)),
            subtitle: Text('${e.value.$1} messages', style: TextStyle(color: AppColors.textSecondary)),
            trailing: Text(_rs(e.value.$2), style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
          ),
    ]);
  }

  Widget _line(String label, String value) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 2),
        child: Row(children: [
          Expanded(child: Text(label, style: TextStyle(color: AppColors.textPrimary))),
          Text(value, style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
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
