import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../services/api_service.dart';
import '../theme/app_theme.dart';
import '../widgets/nt_ui.dart';
import 'business_account.dart';

/// GST invoices for every payment NeuraTalk confirmed, and the business's own
/// GST details (GSTIN, legal name, address, state) printed on new invoices.
class BusinessInvoicesScreen extends StatefulWidget {
  const BusinessInvoicesScreen({super.key});

  @override
  State<BusinessInvoicesScreen> createState() => _BusinessInvoicesScreenState();
}

class _BusinessInvoicesScreenState extends State<BusinessInvoicesScreen> {
  Map<String, dynamic>? _details;
  Map<String, String> _states = const {};
  List<Map<String, dynamic>>? _invoices;
  String? _error;

  String get _base => context.read<BusinessAccount>().base;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _load());
  }

  Future<void> _load() async {
    try {
      final results = await Future.wait([ApiService.get('$_base/tax-details'), ApiService.get('$_base/invoices')]);
      final t = results[0] as Map, l = results[1] as Map;
      if (!mounted) return;
      setState(() {
        _details = t['details'] is Map ? Map<String, dynamic>.from(t['details'] as Map) : null;
        _states = (t['states'] as Map? ?? const {}).map((k, v) => MapEntry('$k', '$v'));
        _invoices = (l['invoices'] as List? ?? const []).whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList();
        _error = null;
      });
    } catch (e) {
      if (mounted) setState(() => _error = e is ApiException ? e.message : 'Check your connection and try again.');
    }
  }

  Future<void> _open(Map<String, dynamic> inv) async {
    try {
      final r = await ApiService.get('$_base/invoices/${inv['id']}/link');
      final ok = await launchUrl(Uri.parse('${ApiService.baseUrl}${r['url']}'), mode: LaunchMode.externalApplication);
      if (!ok && mounted) _snack("Couldn't open the browser.");
    } catch (e) {
      _snack(e is ApiException ? e.message : "Couldn't open the invoice.");
    }
  }

  void _snack(String m) {
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(m)));
  }

  Future<void> _edit() async {
    final account = context.read<BusinessAccount>();
    final saved = await Navigator.push<bool>(context, MaterialPageRoute(
      builder: (_) => ChangeNotifierProvider<BusinessAccount>.value(value: account, child: _TaxDetailsForm(details: _details, states: _states)),
    ));
    if (saved == true) {
      await _load();
      _snack('Saved. New invoices will use these details.');
    }
  }

  static String _rs(num p) => '₹${(p / 100).toStringAsFixed(2)}';
  static String _day(Object? iso) {
    final t = iso == null ? null : DateTime.tryParse('$iso')?.toLocal();
    if (t == null) return '';
    const m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return '${t.day} ${m[t.month - 1]} ${t.year}';
  }

  @override
  Widget build(BuildContext context) {
    final list = _invoices;
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('GST invoices')),
      body: _error != null
          ? NtEmptyState(icon: Icons.wifi_off, title: "Couldn't load invoices", message: _error!, error: true, actionLabel: 'Try again', onAction: _load)
          : list == null
              ? Center(child: CircularProgressIndicator(color: AppColors.cyan))
              : RefreshIndicator(
                  onRefresh: _load,
                  child: ListView(padding: const EdgeInsets.only(bottom: 32), children: [
                    Container(
                      margin: const EdgeInsets.fromLTRB(16, 12, 16, 0),
                      padding: const EdgeInsets.all(14),
                      decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(14), border: Border.all(color: AppColors.border)),
                      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Expanded(
                          child: _details == null
                              ? Text('Add your billing name and address. Add your GSTIN to claim input tax credit.', style: TextStyle(color: AppColors.textSecondary))
                              : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                  Text('${_details!['legalName']}', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w700)),
                                  const SizedBox(height: 2),
                                  Text(
                                    _details!['gstin'] != null ? 'GSTIN ${_details!['gstin']}' : 'No GSTIN (unregistered)',
                                    style: TextStyle(color: AppColors.textSecondary, fontSize: 13),
                                  ),
                                  if (_details!['address'] != null)
                                    Text('${_details!['address']}', style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
                                ]),
                        ),
                        TextButton(onPressed: _edit, child: Text(_details == null ? 'Add' : 'Edit')),
                      ]),
                    ),
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 20, 16, 4),
                      child: Text('INVOICES', style: TextStyle(color: AppColors.textMuted, fontSize: 12.5, fontWeight: FontWeight.w700, letterSpacing: 0.6)),
                    ),
                    if (list.isEmpty)
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 16),
                        child: Text('No invoices yet. One appears here when NeuraTalk confirms your payment.', style: TextStyle(color: AppColors.textSecondary)),
                      )
                    else
                      for (final inv in list)
                        ListTile(
                          onTap: () => _open(inv),
                          leading: CircleAvatar(backgroundColor: AppColors.blueTint, child: Icon(Icons.receipt_long_outlined, color: AppColors.cyan)),
                          title: Text('${inv['number']}', style: TextStyle(color: AppColors.ink, fontWeight: FontWeight.w600)),
                          subtitle: Text(
                            '${_day(inv['date'])} · ${_rs(inv['totalPaise'] as num)}'
                            '${((inv['taxPaise'] as num?) ?? 0) > 0 ? ' (GST ${_rs(inv['taxPaise'] as num)})' : ''}'
                            '\n${inv['type'] == 'bill_of_supply' ? 'Bill of supply' : 'Tax invoice'}',
                            style: TextStyle(color: AppColors.textSecondary),
                          ),
                          isThreeLine: true,
                          trailing: const Icon(Icons.open_in_new, size: 20),
                        ),
                    Padding(
                      padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
                      child: Text('Tap an invoice to open it. Use Share or Print in the browser to save it as PDF.',
                          style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
                    ),
                  ]),
                ),
    );
  }
}

class _TaxDetailsForm extends StatefulWidget {
  const _TaxDetailsForm({required this.details, required this.states});
  final Map<String, dynamic>? details;
  final Map<String, String> states;

  @override
  State<_TaxDetailsForm> createState() => _TaxDetailsFormState();
}

class _TaxDetailsFormState extends State<_TaxDetailsForm> {
  late final _gstin = TextEditingController(text: '${widget.details?['gstin'] ?? ''}');
  late final _name = TextEditingController(text: '${widget.details?['legalName'] ?? ''}');
  late final _address = TextEditingController(text: '${widget.details?['address'] ?? ''}');
  late String? _state = widget.details?['stateCode'] as String?;
  bool _saving = false;
  String? _error;

  @override
  void dispose() {
    _gstin.dispose();
    _name.dispose();
    _address.dispose();
    super.dispose();
  }

  String? get _stateFromGstin {
    final g = _gstin.text.trim();
    return RegExp(r'^\d{2}').hasMatch(g) && widget.states.containsKey(g.substring(0, 2)) ? g.substring(0, 2) : null;
  }

  Future<void> _save() async {
    setState(() { _saving = true; _error = null; });
    try {
      await ApiService.put('${context.read<BusinessAccount>().base}/tax-details', {
        'gstin': _gstin.text.trim().isEmpty ? null : _gstin.text.trim().toUpperCase(),
        'legalName': _name.text.trim(),
        'address': _address.text.trim(),
        'stateCode': _stateFromGstin ?? _state,
      });
      if (mounted) Navigator.pop(context, true);
    } catch (e) {
      if (mounted) setState(() => _error = e is ApiException ? e.message : 'Check your connection and try again.');
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final fromGstin = _stateFromGstin;
    final codes = widget.states.keys.toList()..sort((a, b) => widget.states[a]!.compareTo(widget.states[b]!));
    return Scaffold(
      backgroundColor: AppColors.background,
      appBar: AppBar(title: const Text('GST details')),
      body: ListView(padding: const EdgeInsets.all(16), children: [
        TextField(
          controller: _gstin,
          maxLength: 15,
          textCapitalization: TextCapitalization.characters,
          decoration: const InputDecoration(labelText: 'GSTIN (optional)', hintText: '36ABCDE1234F1Z5'),
          onChanged: (_) => setState(() {}),
        ),
        TextField(controller: _name, maxLength: 120, decoration: const InputDecoration(labelText: 'Legal name (as on PAN / GST)')),
        TextField(controller: _address, maxLength: 400, maxLines: 3, minLines: 2, decoration: const InputDecoration(labelText: 'Billing address')),
        const SizedBox(height: 8),
        DropdownButtonFormField<String>(
          initialValue: fromGstin ?? (codes.contains(_state) ? _state : null),
          decoration: InputDecoration(labelText: 'State', helperText: fromGstin != null ? 'Taken from your GSTIN' : null),
          items: [for (final c in codes) DropdownMenuItem(value: c, child: Text(widget.states[c]!))],
          onChanged: fromGstin != null ? null : (v) => setState(() => _state = v),
        ),
        if (_error != null) Padding(padding: const EdgeInsets.only(top: 12), child: Text(_error!, style: TextStyle(color: AppColors.red))),
        const SizedBox(height: 20),
        FilledButton(
          onPressed: _saving ? null : _save,
          child: _saving ? const SizedBox(height: 18, width: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Save'),
        ),
        const SizedBox(height: 8),
        Text('Invoices already issued don\'t change.', style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
      ]),
    );
  }
}
